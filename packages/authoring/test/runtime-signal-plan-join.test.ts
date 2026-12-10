/**
 * Runtime signal plan join proof: drive REAL authored TSX through the REAL producers of
 * all three supplier lanes and check that they agree.
 *
 *   roster      `deriveAuthenticatedAuthoredSiteRoster` (daemon)
 *   compiler    `compileRevisionImage` -> `signalFacts` (client-executor)
 *   effects     `analyzeSignalContinuityFacts` -> `receiverFacts` (via the publication owner)
 *   matcher     `prepareDirectAuthoredSiteCorrespondenceV2` (daemon; fixture declaration pairs)
 *   join        `deriveRuntimeSignalPlanV1` (daemon)
 *
 * Every lane landed with hand-built inputs standing in for the others. These
 * cases use one real cold compile per revision instead, so an address, a slot
 * spelling or a fingerprint that only agrees on paper fails here.
 *
 * The fixtures are the authored-site identity cases (body edit, preserving wrapper,
 * twice-read control, keyed list) plus the rename/insert mutation control, the move
 * and kind-change resets, and the fingerprint cases. Every verdict below is the
 * one the real pipeline reaches.
 */
import { CANONICAL_DIGEST_HEX_LENGTH } from "@karst/crypto";
import { beforeAll, describe, expect, it } from "vitest";

import {
  currentClientApplicationPlanV1,
  validatePatchManifest,
  type PatchManifest,
} from "@karst/atlas";
import type { EmitRevisionOutput, EmittedModule } from "@karst/client-compiler";

import { assembleRevisionManifest } from "../src/client-revision";
import {
  ENTRY,
  IMAGE_A,
  IMAGE_B,
  MODULE,
  coldPlan,
  join,
  originAt,
  refKey,
  revision,
  rowFor,
  type Revision,
} from "./runtime-signal-plan-harness";

const EDITOR = `export function Editor(props: {}) {
  const [draft, setDraft] = createSignal("");
  return <input value={draft()} onInput={(e) => setDraft(e.target.value)} />;
}`;

const app = (body: string) => `export function App(props: {}) {
  return ${body};
}
`;

const wrapperModule = (body: string) => `import { createSignal } from "solid-js";

${EDITOR}

export function Card(props: { children?: Children }) {
  return <section>{props.children}</section>;
}

export function Twice(props: { children?: Children }) {
  return <section>{props.children}{props.children}</section>;
}

${app(body)}`;

interface Fixtures {
  readonly base: Revision;
  readonly bodyEdit: Revision;
  readonly outsideEdit: Revision;
  readonly renamed: Revision;
  readonly retyped: Revision;
  readonly opaqueBefore: Revision;
  readonly opaqueAfter: Revision;
  readonly wrapBefore: Revision;
  readonly wrapAfter: Revision;
  readonly keyed: Revision;
  readonly movedBefore: Revision;
  readonly moved: Revision;
  readonly zero: Revision;
  readonly one: Revision;
  readonly plainAfter: Revision;
  readonly moduleSignalBefore: Revision;
  readonly moduleSignalAfter: Revision;
}

let fixtures: Fixtures;

beforeAll(async () => {
  const opaque = (label: string) => `import { createSignal } from "solid-js";

export function Editor(props: { initial: string }) {
  const [draft, setDraft] = createSignal(props.initial);
  return <input value={draft()} onInput={(e) => setDraft(e.target.value)} />;
}

${app(`<div>${label}<Editor initial="x" /></div>`)}`;
  // `Editor` holds the signal; `Sidebar` is where the move case sends it. The
  // binder name is the same on both sides, so only the component decides.
  const CONST = '  const [draft, setDraft] = createSignal("");\n';
  const sidebarModule = (editorBody: string, sidebarBody: string) =>
    `import { createSignal } from "solid-js";

export function Editor(props: {}) {
${editorBody}  return <input />;
}

export function Sidebar(props: {}) {
${sidebarBody}  return <aside />;
}

${app("<div><Editor /><Sidebar /></div>")}`;
  const counter = (initial: string) => `import { createSignal } from "solid-js";

export function Editor(props: {}) {
  const [count, setCount] = createSignal(${initial});
  return <button onClick={() => setCount(count() + 1)}>{String(count())}</button>;
}

${app("<div><Editor /></div>")}`;
  // A module-level destructured signal beside a component-scoped one. Only
  // `total` owns the module statement, but its roster row binds `setTotal` too.
  const moduleSignal = (placeholder: string) => `import { createSignal } from "solid-js";

const [total, setTotal] = createSignal(0);

export function App(props: {}) {
  const [draft, setDraft] = createSignal("");
  return <input placeholder="${placeholder}" value={draft()} onInput={(e) => setDraft(String(total()) + e.target.value + String(setTotal))} />;
}
`;
  const [
    base,
    bodyEdit,
    outsideEdit,
    renamed,
    retyped,
    opaqueBefore,
    opaqueAfter,
    wrapBefore,
    wrapAfter,
    keyed,
    movedBefore,
    moved,
    zero,
    one,
    plainAfter,
    moduleSignalBefore,
    moduleSignalAfter,
  ] = await Promise.all([
    revision(
      `import { createSignal } from "solid-js";

${EDITOR}

${app("<div><Editor /></div>")}`,
      0,
      "a",
    ),
    // Body edit: one attribute inside Editor's JSX; the signal is untouched.
    revision(
      `import { createSignal } from "solid-js";

export function Editor(props: {}) {
  const [draft, setDraft] = createSignal("");
  return <input placeholder="Todo" value={draft()} onInput={(e) => setDraft(e.target.value)} />;
}

${app("<div><Editor /></div>")}`,
      1,
      "b",
    ),
    // Control for the body edit: Editor is byte-identical, App changes.
    revision(
      `import { createSignal } from "solid-js";

${EDITOR}

${app("<section><Editor /></section>")}`,
      1,
      "c",
    ),
    // Mutation control: `draft` -> `value`, with `count` inserted ABOVE it.
    revision(
      `import { createSignal } from "solid-js";

export function Editor(props: {}) {
  const [count] = createSignal(0);
  const [value, setValue] = createSignal("");
  return <input value={value() + String(count())} onInput={(e) => setValue(e.target.value)} />;
}

${app("<div><Editor /></div>")}`,
      1,
      "d",
    ),
    // Type change: createSignal("") becomes createSignal(0).
    revision(
      `import { createSignal } from "solid-js";

export function Editor(props: {}) {
  const [draft, setDraft] = createSignal(0);
  return <input value={String(draft())} onInput={() => setDraft(1)} />;
}

${app("<div><Editor /></div>")}`,
      1,
      "e",
    ),
    revision(opaque("a"), 0, "6"),
    revision(opaque("b"), 1, "7"),
    revision(wrapperModule("<div><Editor /><Editor /></div>"), 0, "8"),
    // Preserving wrapper (Card reads children once) and the twice-read control (Twice reads twice).
    revision(wrapperModule("<div><Card><Editor /></Card><Twice><Editor /></Twice></div>"), 1, "9"),
    // Keyed list: a keyed For of editors.
    revision(
      `import { createSignal, For } from "solid-js";

${EDITOR}

export function App(props: {}) {
  const [rows, setRows] = createSignal([]);
  return (
    <ul>
      <For each={rows()} keyed={(row) => row.id}>
        {(row) => <li><Editor /></li>}
      </For>
    </ul>
  );
}
`,
      0,
      "f",
    ),
    revision(sidebarModule(CONST, ""), 0, "0"),
    // The same binder name, one component over.
    revision(sidebarModule("", CONST), 1, "1"),
    revision(counter("0"), 0, "2"),
    // The fingerprint is the local shape, which is unchanged, so the value still transfers.
    revision(counter("1"), 1, "3"),
    // The declaration holding the signal stops being a component: NF lowers a
    // module-scope uncapitalized function to `FuncDecl`, not `ComponentDecl`.
    // The `const` statement itself is byte-identical.
    revision(
      `import { createSignal } from "solid-js";

export function editor(props: {}) {
  const [draft, setDraft] = createSignal("");
  return draft() + String(setDraft);
}

${app("<div>{editor()}</div>")}`,
      1,
      "4",
    ),
    revision(moduleSignal("a"), 0, "5"),
    revision(moduleSignal("b"), 1, "e"),
  ]);
  fixtures = {
    base,
    bodyEdit,
    outsideEdit,
    renamed,
    retyped,
    opaqueBefore,
    opaqueAfter,
    wrapBefore,
    wrapAfter,
    keyed,
    movedBefore,
    moved,
    zero,
    one,
    plainAfter,
    moduleSignalBefore,
    moduleSignalAfter,
  };
}, 300_000);

describe("real signal origins across a certified transition", () => {
  it("derives scope transfer, reset, helper refusal, and cold decisions from authored revisions", async () => {
    const scope = (getter: string, setter: string, initial: string, body = "") =>
      `import { createSignal } from "solid-js";\n` +
      `const [${getter}, ${setter}] = createSignal(${initial});\n` +
      `export function App(props: {}) { return <div title="${body}">{String(${getter}())}</div>; }\n`;
    const [before, unrelated, equalShape, changedShape, renamedGetter, renamedSetter, helper] =
      await Promise.all([
        revision(scope("count", "setCount", "0"), 0, "a"),
        revision(scope("count", "setCount", "0", "edited"), 1, "b"),
        revision(scope("count", "setCount", "1"), 1, "c"),
        revision(scope("count", "setCount", '"zero"'), 1, "d"),
        revision(scope("total", "setCount", "0"), 1, "e"),
        revision(scope("count", "setTotal", "0"), 1, "f"),
        revision(
          `import { createSignal } from "solid-js";\n` +
            `function make() { const pair = createSignal(0); return pair; }\n` +
            `const [count, setCount] = make();\n` +
            `export function App(props: {}) { return <div>{String(count())}</div>; }\n`,
          1,
          "0",
        ),
      ]);
    const slot = `${MODULE}#<module-scope>`;
    const [source] = originAt(coldPlan(before), slot);
    expect(source?.predecessor).toEqual({ kind: "none", reason: "unmatched-target" });
    expect(source?.transferable).toBe(true);
    for (const current of [unrelated, equalShape]) {
      const joined = await join(before, current);
      expect(originAt(joined.plan, slot).map((row) => row.predecessor)).toEqual([
        {
          kind: "preserved",
          originId: source!.originId,
          declarationSlot: slot,
        },
      ]);
    }
    for (const current of [changedShape, renamedGetter, renamedSetter]) {
      const joined = await join(before, current);
      expect(originAt(joined.plan, slot)).toHaveLength(1);
      expect(originAt(joined.plan, slot)[0]!.predecessor.kind).toBe("none");
    }
    const helperJoined = await join(before, helper);
    // The nested call has no statement-level roster address. It remains an
    // untagged scope creation and therefore has no transferable plan origin.
    expect(helper.publication.signalFacts.untagged).toEqual([
      {
        declarationSlot: slot,
        site: null,
      },
    ]);
    expect(originAt(helperJoined.plan, slot)).toEqual([]);
  }, 300_000);

  it("body edit: the signal inside the edited component is preserved", async () => {
    const { base, bodyEdit } = fixtures;
    const [previousOrigin] = base.publication.signalFacts.origins;
    const [currentOrigin] = bodyEdit.publication.signalFacts.origins;
    // Both revisions tag exactly one native `createSignal`, addressed at the
    // statement that declares it inside `Editor`.
    expect(previousOrigin?.declarationSlot).toBe(`${MODULE}#Editor`);
    expect(currentOrigin?.declarationSlot).toBe(`${MODULE}#Editor`);
    expect(currentOrigin?.declaration.contentId).toBe(
      bodyEdit.roster.rows.find(
        (row) => JSON.stringify(row.ref) === JSON.stringify(currentOrigin?.declaration.ref),
      )?.contentId,
    );
    expect(currentOrigin?.fingerprint).toBe(previousOrigin?.fingerprint);

    const joined = await join(base, bodyEdit);

    // Name contract: `Editor`'s own row breaks on the body edit, with `name-contract`
    // declaration evidence. That break stays continuous, so the
    // unchanged `const` under it preserves and the state transfers.
    expect(originAt(joined.plan, `${MODULE}#Editor`).map((row) => row.predecessor)).toEqual([
      {
        kind: "preserved",
        originId: previousOrigin!.originId,
        declarationSlot: previousOrigin!.declarationSlot,
      },
    ]);

    // The signal's own row is a component-scoped declaration row, and the
    // certifier pairs it instead of emitting remove plus add.
    const declarationRow = bodyEdit.roster.rows.find(
      (row) => refKey(row.ref) === refKey(currentOrigin!.declaration.ref),
    );
    expect(declarationRow?.kind).toBe("declaration");
    expect(
      (declarationRow as { declarations: readonly { scope: string }[] }).declarations.map(
        (declaration) => declaration.scope,
      ),
    ).toEqual(["component", "component"]);
    expect(rowFor(joined.authoredSites, "next", currentOrigin!.declaration.ref)?.kind).toBe(
      "preserve",
    );

    // The enclosing `Editor` declaration row breaks, by the name contract.
    const editorRow = bodyEdit.roster.rows.find(
      (row) =>
        row.kind === "declaration" &&
        row.declarations.some(
          (declaration) => declaration.scope === "module" && declaration.localName === "Editor",
        ),
    )!;
    const editorTransition = rowFor(joined.authoredSites, "next", editorRow.ref);
    expect(editorTransition?.kind).toBe("break");
    expect(
      joined.correspondence.declarations.filter(
        (row) => row.previous.scope === "module" && row.previous.localName === "Editor",
      ),
    ).toEqual([
      {
        previous: { scope: "module", modulePath: MODULE, localName: "Editor" },
        next: { scope: "module", modulePath: MODULE, localName: "Editor" },
        identity: "break",
        evidence: "name-contract",
      },
    ]);
  });

  it("an untouched component keeps its signal when only its caller changes", async () => {
    // THE FULL-OWNER GUARD. The plan must come from the FULL publication owner, which is
    // what `project-authoring-host.ts` passes as `current` and what `join` passes here.
    // `emitDelta().signalFacts` covers only the selected chunks — here just `App` — so a plan
    // built from it would drop `Editor`'s retained origin and the client would read it as an
    // untagged creation. The `originAt(..., #Editor)` assertion below is exactly that check.
    //
    // `Editor` is byte-identical here, so both its own row and the `const`
    // under it preserve outright.
    const { base, outsideEdit } = fixtures;
    const joined = await join(base, outsideEdit);
    const [previousOrigin] = base.publication.signalFacts.origins;
    const [origin] = outsideEdit.publication.signalFacts.origins;
    const editorRow = outsideEdit.roster.rows.find(
      (row) =>
        row.kind === "declaration" &&
        row.declarations.some(
          (declaration) => declaration.scope === "module" && declaration.localName === "Editor",
        ),
    )!;

    expect(rowFor(joined.authoredSites, "next", editorRow.ref)?.kind).toBe("preserve");
    expect(rowFor(joined.authoredSites, "next", origin!.declaration.ref)?.kind).toBe("preserve");
    expect(originAt(joined.plan, `${MODULE}#Editor`).map((row) => row.predecessor)).toEqual([
      {
        kind: "preserved",
        originId: previousOrigin!.originId,
        declarationSlot: previousOrigin!.declarationSlot,
      },
    ]);
  });

  it("a component-scoped const moved to another component is never preserved", async () => {
    // Same module, same binder names, byte-identical statement: only the
    // component changed. Component-scoped declarations are paired by component,
    // and nothing matches them structurally, so this is a remove plus an add.
    const { movedBefore, moved } = fixtures;
    const joined = await join(movedBefore, moved);
    const [previous] = movedBefore.publication.signalFacts.origins;
    const [current] = moved.publication.signalFacts.origins;
    expect(previous?.declarationSlot).toBe(`${MODULE}#Editor`);
    expect(current?.declarationSlot).toBe(`${MODULE}#Sidebar`);
    expect(previous?.fingerprint).toBe(current?.fingerprint);

    expect(rowFor(joined.authoredSites, "next", current!.declaration.ref)?.kind).toBe("add");
    expect(joined.plan.origins.map((row) => row.predecessor)).toEqual([
      { kind: "none", reason: "unmatched-target" },
    ]);
  });

  it("keeps a component signal when the module scope holds a destructured signal", async () => {
    // The case that first exposed the module-scope pairing bug. The module
    // statement `const [total, setTotal] = createSignal(0)` binds two names and
    // only `total` owns the declaration, so the certifier used to refuse the
    // whole join with `a multi-binding source row is only partially paired`
    // and nothing downstream ran.
    const { moduleSignalBefore, moduleSignalAfter } = fixtures;
    const joined = await join(moduleSignalBefore, moduleSignalAfter);
    const previousOrigin = moduleSignalBefore.publication.signalFacts.origins.find(
      (row) => row.declarationSlot === `${MODULE}#App`,
    );
    expect(previousOrigin).toBeDefined();
    const scopeSlot = `${MODULE}#<module-scope>`;
    const previousModuleOrigin = moduleSignalBefore.publication.signalFacts.origins.find(
      (row) => row.declarationSlot === scopeSlot,
    );
    const currentModuleOrigin = moduleSignalAfter.publication.signalFacts.origins.find(
      (row) => row.declarationSlot === scopeSlot,
    );
    expect(previousModuleOrigin).toBeDefined();
    expect(currentModuleOrigin?.transferable).toBe(true);
    expect(originAt(joined.plan, scopeSlot).map((row) => row.predecessor)).toEqual([
      {
        kind: "preserved",
        originId: previousModuleOrigin!.originId,
        declarationSlot: scopeSlot,
      },
    ]);

    expect(originAt(joined.plan, `${MODULE}#App`).map((row) => row.predecessor)).toEqual([
      {
        kind: "preserved",
        originId: previousOrigin!.originId,
        declarationSlot: previousOrigin!.declarationSlot,
      },
    ]);
    // Both binders of the module statement pair, and its row preserves.
    expect(
      joined.correspondence.declarations.filter(
        (row) =>
          row.previous.scope === "module" &&
          (row.previous.localName === "total" || row.previous.localName === "setTotal"),
      ),
    ).toEqual([
      {
        previous: { scope: "module", modulePath: MODULE, localName: "total" },
        next: { scope: "module", modulePath: MODULE, localName: "total" },
        identity: "equal",
        evidence: "exact-content",
      },
      {
        previous: { scope: "module", modulePath: MODULE, localName: "setTotal" },
        next: { scope: "module", modulePath: MODULE, localName: "setTotal" },
        identity: "equal",
        evidence: "exact-content",
      },
    ]);
    const totalRow = moduleSignalAfter.roster.rows.find(
      (row) =>
        row.kind === "declaration" &&
        row.declarations.some((declaration) => declaration.localName === "setTotal"),
    )!;
    expect(rowFor(joined.authoredSites, "next", totalRow.ref)?.kind).toBe("preserve");
  });

  it("a declaration that stops being a component never preserves its signal", async () => {
    // The `const` statement is byte-identical, and it still declares `draft`
    // and `setDraft`. Only its container changed kind.
    //
    // NOTE: the landed NF recognizes a component by module-scope capitalization
    // (`normalize.ts`, "Component recognition"), not by a JSX return, so a
    // container whose NF kind changes takes the component scope of its body
    // with it, and the compiler tags no origin outside a component at all.
    // Nothing is preserved because nothing is even addressed. The pure kind
    // change at a paired enclosing row is covered by the hand-built cases in
    // `runtime-signal-plan-derivation.test`.
    const { base, plainAfter } = fixtures;
    const joined = await join(base, plainAfter);
    const container = plainAfter.roster.rows.find(
      (row) =>
        row.kind === "declaration" &&
        row.declarations.some(
          (declaration) => declaration.scope === "module" && declaration.localName === "editor",
        ),
    )!;
    expect(container.kind === "declaration" && container.nfKind).toBe("FuncDecl");
    expect(
      plainAfter.roster.rows.filter(
        (row) =>
          row.kind === "declaration" &&
          row.declarations.some((declaration) => declaration.scope === "component"),
      ),
    ).toEqual([]);
    expect(plainAfter.publication.signalFacts.origins).toEqual([]);
    expect(joined.plan.origins).toEqual([]);
  });

  it("a renamed binder with a signal inserted above it never inherits the wrong state", async () => {
    // The safety property this case exists for. Predecessor: one signal,
    // `draft`, at the first statement of `Editor`. Successor: `count` inserted
    // above it and `draft` renamed to `value`.
    const { base, renamed } = fixtures;
    const joined = await join(base, renamed);
    const [predecessorOrigin] = base.publication.signalFacts.origins;
    const origins = renamed.publication.signalFacts.origins;
    expect(origins).toHaveLength(2);

    // Keyed by order, the inserted `count` occupies the predecessor's site id
    // and its fingerprint differs; keyed by name, nothing pairs. `draft` and
    // `setDraft` are gone, so the real certifier decides both rows are `add`.
    const inserted = origins.find((row) => row.fingerprint !== predecessorOrigin!.fingerprint)!;
    const carried = origins.find((row) => row.fingerprint === predecessorOrigin!.fingerprint)!;
    expect(inserted.declaration.ref.siteId).toBe(predecessorOrigin!.declaration.ref.siteId);
    expect(rowFor(joined.authoredSites, "next", inserted.declaration.ref)?.kind).toBe("add");
    expect(rowFor(joined.authoredSites, "next", carried.declaration.ref)?.kind).toBe("add");

    // SAFE either way: `none`, or `preserved` to the renamed statement — never
    // the inserted signal taking `draft`'s state.
    for (const row of joined.plan.origins) {
      if (row.predecessor.kind === "preserved") {
        expect(row.declaration.ref.siteId).toBe(carried.declaration.ref.siteId);
      } else {
        expect(row.predecessor).toEqual({ kind: "none", reason: "unmatched-target" });
      }
    }
    expect(joined.plan.origins.filter((row) => row.predecessor.kind === "preserved")).toEqual([]);
  });

  it("the local-shape fingerprint survives the whole pipeline and separates incompatible state", async () => {
    const { base, retyped, opaqueBefore, opaqueAfter, zero, one } = fixtures;
    const [before] = base.publication.signalFacts.origins;
    const [after] = retyped.publication.signalFacts.origins;
    // `createSignal("")` and `createSignal(0)` are both proved, and different.
    expect(before?.fingerprint).toMatch(/^b3:[0-9a-f]+$/u);
    expect(after?.fingerprint).toMatch(/^b3:[0-9a-f]+$/u);
    expect(after?.fingerprint).not.toBe(before?.fingerprint);
    // `createSignal(props.initial)` is unproved on both sides.
    expect(opaqueBefore.publication.signalFacts.origins[0]?.fingerprint).toBeNull();
    expect(opaqueAfter.publication.signalFacts.origins[0]?.fingerprint).toBeNull();
    // Transferability is carried through unchanged: a value initializer is
    // transferable, an opaque `props` read fails closed.
    expect(after?.transferable).toBe(true);
    expect(opaqueAfter.publication.signalFacts.origins[0]?.transferable).toBe(false);

    // Both pairs reach the fingerprint comparison and refuse there: one
    // because the proved shapes differ, one because neither side is proved.
    for (const joined of [await join(base, retyped), await join(opaqueBefore, opaqueAfter)]) {
      expect(originAt(joined.plan, `${MODULE}#Editor`).map((row) => row.predecessor)).toEqual([
        { kind: "none", reason: "state-incompatible" },
      ]);
    }

    // `createSignal(0)` to `createSignal(1)` keeps the local shape, so the
    // edited statement still transfers.
    const [zeroOrigin] = zero.publication.signalFacts.origins;
    const [oneOrigin] = one.publication.signalFacts.origins;
    expect(oneOrigin?.fingerprint).toBe(zeroOrigin?.fingerprint);
    const counted = await join(zero, one);
    expect(originAt(counted.plan, `${MODULE}#Editor`).map((row) => row.predecessor)).toEqual([
      {
        kind: "preserved",
        originId: zeroOrigin!.originId,
        declarationSlot: zeroOrigin!.declarationSlot,
      },
    ]);
  });
});

describe("chain links joined with real receiver facts", () => {
  it("preserving wrapper proves receiversSingleShot and the twice-read control refutes it", async () => {
    const { wrapBefore, wrapAfter } = fixtures;
    // The effects lane keys by `<module>#<local>`; the compiler's `receivers`
    // list uses the same spelling, which is what makes the join possible.
    expect(wrapAfter.publication.receiverFacts.get(`${MODULE}#Card`)).toEqual({
      childrenReadOnce: true,
    });
    expect(wrapAfter.publication.receiverFacts.get(`${MODULE}#Twice`)).toEqual({
      childrenReadOnce: false,
    });

    const joined = await join(wrapBefore, wrapAfter);
    // `Editor` is byte-identical across the wrap, so its signal is preserved
    // while `App`'s JSX changes around it.
    const [previousOrigin] = wrapBefore.publication.signalFacts.origins;
    expect(originAt(joined.plan, `${MODULE}#Editor`).map((row) => row.predecessor)).toEqual([
      {
        kind: "preserved",
        originId: previousOrigin!.originId,
        declarationSlot: previousOrigin!.declarationSlot,
      },
    ]);
    const placements = joined.plan.links.map((link) => link.placement);
    // `<Card>` and `<Twice>` sit in App's own body; the `<Editor />` inside each
    // is passed as children, and only Card's receiver reads once.
    expect(placements).toEqual([
      { kind: "body" },
      { kind: "passed-children", receiversSingleShot: true },
      { kind: "body" },
      { kind: "passed-children", receiversSingleShot: false },
    ]);
    expect(joined.plan.links.every((link) => link.declarationSlot === ENTRY)).toBe(true);
  });

  // WHAT THE CERTIFIER PAIRS HERE, and what the chain moves do beside it. Wrapping a placement edits the
  // declaration that holds it, which is certified `break` by the name contract. That break stays
  // continuous, so `App`'s unique `<div>` preserves by equal head. The two predecessor
  // editors are indistinguishable siblings and the successor put one in each of two different
  // wrappers, so neither the certifier nor the chain-move matcher pairs them: both predecessor placements are
  // RETIRED rather than left to coincide with a successor path. The single-editor wrap that does
  // translate is in `runtime-signal-chain-moves.test.ts`.
  it("a real wrap preserves the unique parent, and retires what the chain moves cannot pair", async () => {
    const { wrapBefore, wrapAfter } = fixtures;
    const joined = await join(wrapBefore, wrapAfter);

    // The editor placements really did move one link deeper.
    const placementOf = (revision: Revision, path: readonly string[]) =>
      revision.publication.authoredSiteBindings.filter(
        (binding) => binding.runtimePath.map((link) => link.site).join("/") === path.join("/"),
      );
    expect(placementOf(wrapBefore, ["s3"])).toHaveLength(1);
    expect(placementOf(wrapAfter, ["s3", "s4"])).toHaveLength(1);

    // App's `<div>` preserves; every predecessor `<Editor />` usage is removed.
    const headOf = (revision: Revision, key: string) => {
      const row = revision.roster.rows.find((candidate) => refKey(candidate.ref) === key);
      return row?.kind !== "element"
        ? undefined
        : row.head.kind === "intrinsic"
          ? row.head.tag
          : row.head.kind === "component"
            ? row.head.binding.localName
            : row.head.kind;
    };
    const appRows = joined.authoredSites.filter((row) =>
      ("previous" in row ? refKey(row.previous) : refKey(row.next)).includes(`#App/`),
    );
    expect(
      appRows.flatMap((row) =>
        row.kind === "preserve" ? [headOf(wrapBefore, refKey(row.previous))] : [],
      ),
    ).toContain("div");
    expect(
      appRows
        .flatMap((row) => (row.kind === "remove" ? [headOf(wrapBefore, refKey(row.previous))] : []))
        .filter((head) => head !== undefined),
    ).toEqual(["Editor", "Editor"]);

    expect(joined.applicationPlan.renames).toEqual([]);
    expect(joined.plan.moves).toEqual([
      { from: [{ kind: "site", site: "s3" }], to: null },
      { from: [{ kind: "site", site: "s4" }], to: null },
    ]);
  });

  it("keyed list emits a `for` link and a `body` row-body link", () => {
    const plan = coldPlan(fixtures.keyed);
    expect(plan.links.map((link) => [link.kind, link.placement])).toEqual([
      ["for", { kind: "body" }],
      ["site", { kind: "body" }],
    ]);
    // Both tagged creations are addressed, nothing fell through to `untagged`.
    expect(plan.origins.map((row) => row.declarationSlot).sort()).toEqual([
      ENTRY,
      `${MODULE}#Editor`,
    ]);
    expect(plan.untagged).toEqual([]);
  });
});

describe("the derived plan as patch-manifest input", () => {
  it("validatePatchManifest reports no issues beside the application plan", async () => {
    const joined = await join(fixtures.wrapBefore, fixtures.wrapAfter);
    const module = (bytes: string, digit: string): EmittedModule => ({
      bytes: new TextEncoder().encode(bytes),
      hash: `b3:${digit.repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
      url: `/m/b3-${digit.repeat(CANONICAL_DIGEST_HEX_LENGTH)}.js`,
      map: new Uint8Array(),
    });
    // Only the module bytes are a fixture; the plans below are the real ones.
    const emit: EmitRevisionOutput = {
      cold: module("cold", "3"),
      linkOwners: [],
      library: module("library", "4"),
      ecosystem: module("ecosystem", "5"),
      sites: new Map(),
      ecosystemTouched: [],
      dynamicModules: [],
      authoredImportTables: [],
      projectNamespaces: [],
      keyedCallbacksClosed: true,
      authoredSiteBindings: [],
      authoredSiteAttributes: [],
      signalFacts: fixtures.wrapAfter.publication.signalFacts,
    };
    const manifest = assembleRevisionManifest({
      emit,
      image: { imageId: IMAGE_B },
      projectId: fixtures.wrapAfter.head.projectId,
      entry: ENTRY,
      patch: {
        compilerExecutionId: fixtures.wrapAfter.publication.compilerExecutionId,
        predecessorImageId: IMAGE_A,
        deltas: [],
        removed: [],
        sourceTarget: joined.sourceTarget,
        applicationPlan: currentClientApplicationPlanV1({
          revision: 1,
          sourceTarget: joined.sourceTarget,
          imageId: IMAGE_B,
          predecessorImageId: IMAGE_A,
          bindings: [],
          renames: [],
          disposals: [],
        }),
        signalPlan: joined.plan,
      },
    }) as PatchManifest;
    expect(validatePatchManifest(manifest)).toEqual([]);
    expect(manifest.signalPlan.links).toEqual(joined.plan.links);
    expect(manifest.signalPlan.predecessorImageId).toBe(IMAGE_A);
  });
});
