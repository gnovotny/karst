// What the supplier says became of every predecessor placement, on REALLY derived
// rosters, correspondence and emitted bindings.
//
// WHY THESE CASES AND NOT SYNTHETIC ONES. The rule exists because the certifier pairs only by its
// content-free rungs: a wrap leaves no certified `preserve` row for the moved usage, so
// a synthetic correspondence with a hand-made one would measure a transition the product never
// produces. Every case here runs authored TSX through the
// real normalizer, roster producer, compiler and certifier (`runtime-signal-plan-harness.ts`) and
// reads `plan.moves` off the production deriver.
//
// HOW TO READ A ROW. `s3 -> s3/s4` translates a live chain; `s3 -> retired` says the predecessor
// placement has no successor and its captured value must never join anything. A placement whose
// path did not change produces no row at all, which is why an unedited `App` is silent here.

import { beforeAll, describe, expect, it } from "vitest";

import type { ChainMoveV1, CurrentClientRuntimePathV1, RuntimeSignalPlanV1 } from "@karst/atlas";

import {
  batchEdit,
  join,
  MODULE,
  refKey,
  revision,
  type Joined,
  type Revision,
} from "./runtime-signal-plan-harness";

const pathText = (path: CurrentClientRuntimePathV1): string =>
  path
    .map((link) => {
      if (link.kind === "site") return link.site;
      if (link.kind === "show") return `${link.site}?${String(link.branch)}`;
      return `${link.site}[${link.kind}]`;
    })
    .join("/");

const moveText = (row: ChainMoveV1): string =>
  `${pathText(row.from)} -> ${row.to === null ? "retired" : pathText(row.to)}`;

const movesOf = (plan: RuntimeSignalPlanV1): string[] => plan.moves.map(moveText).sort();

/** Every emitted placement of the image, as `base|path`, for the sanity assertions. */
const placementsOf = (target: Revision): string[] =>
  target.publication.authoredSiteBindings
    .map((binding) => `${pathText(binding.declarationBase)}|${pathText(binding.runtimePath)}`)
    .sort();

const EDITOR = `export function Editor(props: { label?: string }) {
  const [draft, setDraft] = createSignal("");
  return <input data-label={props.label} value={draft()} onInput={(e) => setDraft(e.target.value)} />;
}`;

const CARD = `export function Card(props: { children?: Children }) {
  return <section>{props.children}</section>;
}`;

const app = (
  body: string,
  extra = "",
) => `import { createSignal${body.includes("<Show") ? ", Show" : ""} } from "solid-js";

${EDITOR}
${extra}
export function App(props: {}) {
  return ${body};
}
`;

interface Pair {
  readonly before: Revision;
  readonly after: Revision;
  readonly joined: Joined;
}

const digits = "0123456789abcdef";
let nextDigit = 0;
async function transition(before: string, after: string): Promise<Pair> {
  const a = digits[nextDigit++ % digits.length]!;
  const b = digits[nextDigit++ % digits.length]!;
  const [previous, current] = await Promise.all([revision(before, 0, a), revision(after, 1, b)]);
  return { before: previous, after: current, joined: await join(previous, current) };
}

const PANEL = `export function Panel(props: {}) {
  return <section><Editor /></section>;
}`;
const PANEL_WRAPPED = `export function Panel(props: {}) {
  return <section><Card><Editor /></Card></section>;
}`;

const BOX = `export function Box(props: { children?: Children }) {
  return <article>{props.children}</article>;
}`;

let wrap: Pair;
let unwrap: Pair;
let insert: Pair;
let containers: Pair;
let labelled: Pair;
let swapped: Pair;
let bare: Pair;
let twinned: Pair;
let renamed: Pair;
let movedAcross: Pair;
let placedTwice: Pair;
let dynamicTail: Pair;
let dynamicShape: Pair;
let inverted: Pair;
let sectionIds: Pair;
let blocksSwapped: Pair;
let blockKept: Pair;
let blockKeptByBatch: Pair;
let blockKeptKeptNodes: Parameters<typeof join>[2];
let blockWrapByHand: Pair;
let blockWrapByBatch: Pair;
let removedAndInserted: Pair;
let removedAndInsertedInDiv: Pair;
let removedAndInsertedInSection: Pair;
let soleRemovedAndInserted: Pair;
let soleRemovedAndInsertedByHand: Pair;
let twinsReplaced: { batch: Pair; hand: Pair };
let brokenAppEdited: Pair;
let brokenCardKept: Pair;

/** The edit an NF operation batch makes, joined with its kept nodes (and the same text by hand). */
async function batchPair(
  source: string,
  operations: Parameters<typeof batchEdit>[1],
): Promise<{ batch: Pair; hand: Pair }> {
  const edited = await batchEdit(source, operations);
  const a = digits[nextDigit++ % digits.length]!;
  const b = digits[nextDigit++ % digits.length]!;
  const [before, after] = await Promise.all([revision(source, 0, a), revision(edited.text, 1, b)]);
  const [batch, hand] = await Promise.all([
    join(before, after, edited.kept(before, after)),
    join(before, after),
  ]);
  return { batch: { before, after, joined: batch }, hand: { before, after, joined: hand } };
}

/** `App` whose body is the given statements, for placements under a block-scoped `const`. */
const blockApp = (body: string, extra = "") => `import { createSignal } from "solid-js";

${EDITOR}
${extra}

export function App(props: { a?: boolean; b?: boolean }) {
${body}
}
`;
const BLOCK_A = "  if (props.a) { const view = <Editor />; return <div>{view}</div>; }";
const BLOCK_B = "  if (props.b) { const view = <Editor />; return <span>{view}</span>; }";
const BLOCK_WRAP =
  "  if (props.a) { const view = <div><Editor /></div>; return view; }\n  return <p>x</p>;";

beforeAll(async () => {
  [
    wrap,
    unwrap,
    insert,
    containers,
    labelled,
    swapped,
    bare,
    twinned,
    renamed,
    movedAcross,
    placedTwice,
    dynamicTail,
    dynamicShape,
    inverted,
    sectionIds,
    blocksSwapped,
    blockKept,
  ] = await Promise.all([
    transition(app("<div><Editor /></div>", CARD), app("<div><Card><Editor /></Card></div>", CARD)),
    transition(app("<div><Card><Editor /></Card></div>", CARD), app("<div><Editor /></div>", CARD)),
    transition(app("<div><Editor /></div>"), app("<div><p>note</p><Editor /></div>")),
    transition(
      app("<div><header><Editor /></header><main><Editor /></main></div>"),
      app("<div><p>x</p><header><Editor /></header><main><Editor /></main></div>"),
    ),
    transition(
      app(`<div><Editor label="notes" /><Editor label="todo" /></div>`),
      app(`<div><p>x</p><Editor label="notes" /><Editor label="todo" /></div>`),
    ),
    transition(
      app(`<div><Editor label="notes" /><Editor label="todo" /></div>`),
      app(`<div><p>x</p><Editor label="todo" /><Editor label="notes" /></div>`),
    ),
    transition(
      app("<div><Editor /><Editor /></div>"),
      app("<div><p>x</p><Editor /><Editor /></div>"),
    ),
    transition(app("<div><Editor /></div>"), app("<div><Editor /><Editor /></div>")),
    transition(
      app("<div><Editor /></div>"),
      `import { createSignal } from "solid-js";

${EDITOR.replace(/Editor/gu, "Writer")}

export function App(props: {}) {
  return <div><Writer /></div>;
}
`,
    ),
    transition(
      app("<div><header><h1>title</h1></header><aside><Editor /></aside></div>"),
      app("<div><header><h1>title</h1><Editor /></header><aside><p>empty</p></aside></div>"),
    ),
    transition(
      app("<div><header><Panel /></header><main><Panel /></main></div>", `${CARD}\n${PANEL}`),
      app(
        "<div><header><Panel /></header><main><Panel /></main></div>",
        `${CARD}\n${PANEL_WRAPPED}`,
      ),
    ),
    transition(
      app("<div><Show when={props.on}><Editor /></Show></div>", CARD),
      app("<div><Show when={props.on}><Card><Editor /></Card></Show></div>", CARD),
    ),
    transition(
      app("<div><Editor /></div>"),
      app("<div><Show when={props.on}><Editor /></Show></div>"),
    ),
    transition(
      app("<div><Card><Box><Card /></Box></Card></div>", `${CARD}\n${BOX}`),
      app("<div><Box><Card /></Box><span><Card /></span></div>", `${CARD}\n${BOX}`),
    ),
    transition(
      app(`<div><section id="a"><Editor /></section><section id="b"><Editor /></section></div>`),
      app(`<div><section id="b"><Editor /></section><section id="a"><Editor /></section></div>`),
    ),
    transition(
      blockApp(`${BLOCK_A}\n${BLOCK_B}\n  return <p>x</p>;`),
      blockApp(`${BLOCK_B}\n${BLOCK_A}\n  return <p>x</p>;`),
    ),
    transition(
      blockApp(`${BLOCK_A}\n  return <p>x</p>;`),
      blockApp(`${BLOCK_A}\n  return <p>y</p>;`),
    ),
  ]);
  // The same edit as `blockKept`, made by an NF operation batch.
  const source = blockApp(`${BLOCK_A}\n  return <p>x</p>;`);
  const edited = await batchEdit(source, (pick) => [
    { kind: "jsx.content.set", target: pick("p"), content: { kind: "text", text: "y" } },
  ]);
  const [previous, current] = await Promise.all([
    revision(source, 0, "d"),
    revision(edited.text, 1, "e"),
  ]);
  blockKeptKeptNodes = edited.kept(previous, current);
  blockKeptByBatch = {
    before: previous,
    after: current,
    joined: await join(previous, current, blockKeptKeptNodes),
  };
  // A wrap inside a block-scoped const, by hand and by an NF operation batch.
  const unwrapped = blockApp(BLOCK_WRAP, CARD);
  const wrapped = await batchEdit(unwrapped, (pick) => [
    { kind: "jsx.replace", target: pick("Editor"), source: "<Card><Editor /></Card>" },
  ]);
  const [before, byHand, byBatch] = await Promise.all([
    revision(unwrapped, 0, "f"),
    revision(wrapped.text, 1, "a"),
    revision(wrapped.text, 1, "b"),
  ]);
  // An editor removed and another inserted by one batch.
  const removeAndInsert =
    (target: string, source: string): Parameters<typeof batchEdit>[1] =>
    (pick) => [
      { kind: "jsx.remove", target: pick(target, 0) },
      { kind: "jsx.insert", parent: pick("main"), placement: { kind: "last" }, source },
    ];
  const twinDivs = app("<main><div><Editor /></div><div><Editor /></div><p>x</p></main>");
  const sole = await batchPair(
    app("<main><Editor /><p>x</p></main>"),
    removeAndInsert("Editor", `<Editor label="new" />`),
  );
  [removedAndInserted, removedAndInsertedInDiv, removedAndInsertedInSection] = (
    await Promise.all([
      batchPair(
        app("<main><Editor /><Editor /><p>x</p></main>"),
        removeAndInsert("Editor", `<Editor label="new" />`),
      ),
      batchPair(twinDivs, removeAndInsert("div", "<div><Editor /></div>")),
      batchPair(twinDivs, removeAndInsert("div", "<section><Editor /></section>")),
    ])
  ).map((pair) => pair.batch) as [Pair, Pair, Pair];
  // Twin editors in an array the batch replaced with a labelled editor prepended.
  twinsReplaced = await batchPair(
    app("<main>{[<Editor />, <Editor />]}<p>x</p></main>"),
    (_pick, node) => [
      {
        kind: "expression.replace",
        target: node("ArrayLit"),
        source: `[<Editor label="n" />, <Editor />, <Editor />]`,
      },
    ],
  );
  // A batch that adds a module declaration, saved with a hint that breaks `App`: the module root
  // is the holder, so `App` and everything in it is unchanged at a kept place.
  const plain = app("<main><Editor /><p>x</p></main>");
  const created = await batchEdit(plain, () => [
    {
      kind: "declaration.create",
      owner: { kind: "module", path: MODULE },
      placement: { kind: "start" },
      source: "export function extra() {\n  return 1;\n}",
    },
  ]);
  const [plainBefore, editedAfter] = await Promise.all([
    revision(plain, 0, "c"),
    revision(created.text, 1, "d"),
  ]);
  const appRef = {
    kind: "module-declaration",
    path: MODULE,
    declarationKind: "component",
    name: "App",
  } as const;
  brokenAppEdited = {
    before: plainBefore,
    after: editedAfter,
    joined: await join(plainBefore, editedAfter, created.kept(plainBefore, editedAfter), [
      { previous: appRef, next: appRef, intent: "break" },
    ]),
  };
  // A batch insert beside a `Card`, saved with a hint that breaks `Card`: the `Card` use is kept,
  // its head does not continue, and the editor inside it is unchanged at a kept place.
  const carded = app("<main><Card><Editor /></Card><p>x</p></main>", CARD);
  const inserted = await batchEdit(carded, (pick) => [
    { kind: "jsx.insert", parent: pick("main"), placement: { kind: "last" }, source: "<i>y</i>" },
  ]);
  const [cardedBefore, insertedAfter] = await Promise.all([
    revision(carded, 0, "e"),
    revision(inserted.text, 1, "f"),
  ]);
  const cardRef = {
    kind: "module-declaration",
    path: MODULE,
    declarationKind: "component",
    name: "Card",
  } as const;
  brokenCardKept = {
    before: cardedBefore,
    after: insertedAfter,
    joined: await join(cardedBefore, insertedAfter, inserted.kept(cardedBefore, insertedAfter), [
      { previous: cardRef, next: cardRef, intent: "break" },
    ]),
  };
  soleRemovedAndInserted = sole.batch;
  soleRemovedAndInsertedByHand = sole.hand;
  blockWrapByHand = { before, after: byHand, joined: await join(before, byHand) };
  blockWrapByBatch = {
    before,
    after: byBatch,
    joined: await join(before, byBatch, wrapped.kept(before, byBatch)),
  };
}, 900_000);

describe("chain moves: a placement the successor still has", () => {
  it("translates a wrapped placement one link deeper", () => {
    // The requirement the preserving wrapper was failing on: the editor's own emitted placement really moved.
    expect(placementsOf(wrap.before)).toEqual(["|s3"]);
    expect(placementsOf(wrap.after)).toEqual(["|s3", "|s3/s4"]);
    // `App` was edited. The certifier keeps its sites continuous, but its shallow
    // fallback pairs the old `<Editor />` with the new `<Card>`, a `break` the application plan
    // disposes. The whole translation is the chain move's.
    expect(wrap.joined.applicationPlan.renames).toEqual([]);
    expect(movesOf(wrap.joined.plan)).toEqual(["s3 -> s3/s4"]);
  });

  it("translates an unwrapped placement one link shallower, and retires the wrapper", () => {
    expect(movesOf(unwrap.joined.plan)).toEqual(["s3 -> retired", "s3/s4 -> s3"]);
  });

  it("translates an EQUAL-LENGTH renumbering, which no rename covers", () => {
    // Site ids are positional per declaration, so one inserted paragraph turns `s3` into `s4`.
    // `App` breaks by the name contract, which keeps its sites continuous, so the
    // certifier preserves the editor and the application plan renames it; the chain move agrees.
    expect(
      insert.joined.applicationPlan.renames.map(
        (row) => `${pathText(row.from)} -> ${pathText(row.to)}`,
      ),
    ).toEqual(["s3 -> s4"]);
    expect(movesOf(insert.joined.plan)).toEqual(["s3 -> s4"]);
  });

  it("keeps two editors in different intrinsic containers apart", () => {
    // `<header>` and `<main>` pair on their tags at the equal-head rung, so each holds exactly one
    // candidate editor and neither needs a tie-break.
    expect(movesOf(containers.joined.plan)).toEqual(["s4 -> s5", "s6 -> s7"]);
  });

  it("pairs two otherwise identical siblings by their static attributes", () => {
    expect(movesOf(labelled.joined.plan)).toEqual(["s3 -> s4", "s4 -> s5"]);
    // Swapping the labels makes the state follow the LABEL, not the position: the `notes` editor
    // was first and is now second.
    expect(movesOf(swapped.joined.plan)).toEqual(["s3 -> s5"]);
  });

  it("pairs intrinsic containers by their static attributes, so state follows the id", () => {
    expect(movesOf(sectionIds.joined.plan)).toEqual(["s4 -> s6", "s6 -> s4"]);
  });

  it("carries a `show` branch through a wrap inside it", () => {
    expect(placementsOf(dynamicTail.before)).toEqual(["|s3?false", "|s3?true", "|s3?true/s4"]);
    expect(placementsOf(dynamicTail.after)).toEqual([
      "|s3?false",
      "|s3?true",
      "|s3?true/s4",
      "|s3?true/s4/s5",
    ]);
    expect(movesOf(dynamicTail.joined.plan)).toEqual(["s3?true/s4 -> s3?true/s4/s5"]);
  });

  it("pairs a twice-placed declaration's bindings per placement, never across them", () => {
    // `Panel` is placed twice — under `<header>` and under `<main>`, which is what lets the two
    // placements pair at all — and holds the editor. The edit wraps the editor INSIDE `Panel`, so
    // `App` is untouched and both panels keep their own paths. Each placement's editor then
    // translates under ITS OWN panel prefix: the pairing is by the declaration base each binding
    // carries, never by the order the two bindings arrive in.
    expect(placementsOf(placedTwice.before)).toEqual(["s4|s4/s3", "s6|s6/s3", "|s4", "|s6"]);
    expect(placementsOf(placedTwice.after)).toEqual([
      "s4|s4/s3",
      "s4|s4/s3/s4",
      "s6|s6/s3",
      "s6|s6/s3/s4",
      "|s4",
      "|s6",
    ]);
    expect(movesOf(placedTwice.joined.plan)).toEqual(["s4/s3 -> s4/s3/s4", "s6/s3 -> s6/s3/s4"]);
  });
});

describe("chain moves: a placement the successor does not have", () => {
  // WHY RETIREMENT IS NOT OPTIONAL. An untranslated predecessor chain keeps its own text, and that
  // text can name a DIFFERENT successor placement. Without these rows the draft of the editor that
  // used to be at `s3` lands in whatever the successor put at `s3`.

  it("retires both of two indistinguishable siblings that renumbered", () => {
    // Nothing separates them: same head, same topology, no static attribute. A positional or
    // equal-count rule would pair them; this one refuses and drops both sources.
    expect(movesOf(bare.joined.plan)).toEqual(["s3 -> retired", "s4 -> retired"]);
  });

  it("retires the one editor a second bare editor was added beside", () => {
    // One versus two is ambiguous, so nothing pairs. The predecessor's `s3` is retired rather than
    // left to coincide with the successor's `s3`, which may be the editor the author just wrote.
    expect(movesOf(twinned.joined.plan)).toEqual(["s3 -> retired"]);
  });

  it("retires a placement whose component declaration was renamed", () => {
    // A rename is not continuous under the name contract, so the heads cannot compare equal and the element never
    // enters a pool with its former self.
    expect(movesOf(renamed.joined.plan)).toEqual(["s3 -> retired"]);
  });

  it("does not pair an editor deleted from one paired container with one added to another", () => {
    // `<header>` and `<aside>` both pair, so the deleted editor's nearest paired ancestor is the
    // aside pair and the added editor's is the header pair. Different anchors, different fallback
    // buckets, no pair: the deleted editor is retired and the added one starts empty.
    expect(movesOf(movedAcross.joined.plan)).toEqual(["s6 -> retired"]);
  });

  it("drops a fallback pair whose nesting contradicts a pair settled in an earlier round", () => {
    // Round one pairs `Box`, and the walk pairs the inner `Card` beneath it. Round two then sees
    // one unpaired `Card` on each side: the OUTER card, which contained `Box`, and the new card in
    // `<span>`, which does not. Pairing them would carry the outer card's state into a new instance.
    expect(movesOf(inverted.joined.plan)).toEqual([
      "s3 -> retired",
      "s3/s4 -> s3",
      "s3/s4/s5 -> s3/s4",
    ]);
  });

  it("retires an editor bound by a block-scoped const, even when the const's row pairs", () => {
    // The accepted correspondence pairs the unchanged binderless \`const view = <Editor />\` row by
    // content, but a content pair is no chain link: a chain through it would rest on equal text,
    // not on the source. An edit elsewhere in \`App\` retires the editor, as it always did.
    expect(movesOf(blockKept.joined.plan)).toEqual(["s4 -> retired"]);
    // Two blocks that each bind \`const view = <Editor />\` swap: both editors retire, never trade
    // drafts across the blocks.
    expect(movesOf(blocksSwapped.joined.plan)).toEqual(["s10 -> retired", "s4 -> retired"]);
  });

  it("keeps an editor bound by a block-scoped const across an NF operation batch elsewhere in `App`", () => {
    // The batch's kept nodes place the unchanged block and the editor in it where they were
    // (`operation` evidence): the editor keeps its chain, so no move row.
    expect(blockKeptKeptNodes).toBeDefined();
    const constRow = blockKeptByBatch.joined.authoredSites.find(
      (row) =>
        row.kind === "preserve" &&
        blockKeptByBatch.joined.previousRoster.rows.some(
          (entry) =>
            entry.kind === "declaration" &&
            entry.declarations.length === 0 &&
            refKey(entry.ref) === refKey(row.previous),
        ),
    );
    expect(constRow).toMatchObject({ kind: "preserve", evidence: { kind: "operation" } });
    expect(movesOf(blockKeptByBatch.joined.plan)).toEqual([]);
  });

  it("translates a wrap under a block-scoped const that an NF operation batch kept; by hand it retires", () => {
    // The batch's kept nodes pair the edited `const view = …` row (`operation`), which links the
    // chain, so the signal walk follows the editor into `<Card>`. The same text saved by hand pairs
    // no link through the const, and the editor retires.
    expect(movesOf(blockWrapByHand.joined.plan)).toEqual(["s5 -> retired"]);
    expect(movesOf(blockWrapByBatch.joined.plan)).toEqual(["s5 -> s5/s6"]);
  });

  it("retires an editor an NF operation batch removed, never pairing it with one the batch inserted", () => {
    // The batch removed the first of two editors and inserted another: the kept second editor
    // keeps its draft, and the removed one's draft goes with it, not into the new editor.
    expect(movesOf(removedAndInserted.joined.plan)).toEqual(["s3 -> retired", "s4 -> s3"]);
    // The same through a removed and an inserted container.
    expect(movesOf(removedAndInsertedInDiv.joined.plan)).toEqual(["s4 -> retired", "s6 -> s4"]);
    expect(movesOf(removedAndInsertedInSection.joined.plan)).toEqual(["s4 -> retired", "s6 -> s4"]);
    expect(movesOf(soleRemovedAndInserted.joined.plan)).toEqual(["s3 -> retired"]);
    // The same text saved by hand carries no evidence of the removal: the only editor on each
    // side pairs (BUGS #6508).
    expect(movesOf(soleRemovedAndInsertedByHand.joined.plan)).toEqual(["s3 -> s4"]);
  });

  it("retires an editor inside a declaration the change breaks, though the batch kept its place", () => {
    // The kept nodes place every row inside `App` (kept positions), but an explicit break of `App`
    // restarts its sites: its declaration chain does not pair continuously.
    expect(movesOf(brokenAppEdited.joined.plan)).toEqual(["s3 -> retired"]);
  });

  it("pairs no element by its kept place under a use whose head does not continue", () => {
    // `Card` is broken, so its kept use pairs as a `break`; the editor inside it is unchanged at
    // its kept place, but its parent pair does not preserve, so the structural rungs take it and,
    // as by hand, it is removed and added, never a pair.
    const editorUse = "d:app/main.tsx#App/s4";
    const kinds = brokenCardKept.joined.authoredSites.flatMap((row) =>
      ("previous" in row && refKey(row.previous) === editorUse) ||
      ("next" in row && refKey(row.next) === editorUse)
        ? [row.kind]
        : [],
    );
    expect(kinds).toEqual(["remove", "add"]);
    expect(movesOf(brokenCardKept.joined.plan)).toEqual(["s3 -> retired"]);
  });

  it("retires twin editors inside an expression the batch replaced, as by hand", () => {
    // The second editor's place in the replacement holds the first's copy: no draft follows a
    // place inside replaced code.
    expect(movesOf(twinsReplaced.hand.joined.plan)).toEqual(["s3 -> retired", "s4 -> retired"]);
    expect(movesOf(twinsReplaced.batch.joined.plan)).toEqual(["s3 -> retired", "s4 -> retired"]);
  });

  it("retires a placement that gained a dynamic link", () => {
    // The successor chain would need a `show` branch bit the predecessor chain never carried, so
    // there is nothing to translate.
    expect(movesOf(dynamicShape.joined.plan)).toEqual(["s3 -> retired"]);
  });
});
