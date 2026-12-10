// Unit delta: a page receives a changed unit as its change from
// the basis unit it holds, and rebuilds exactly the unit the issuer prepared.
import { describe, expect, it } from "vitest";
import { canonicalJsonBytes } from "@karst/crypto";
import {
  applyNfUnitDeltaV1,
  decodeNfRecordV1,
  decodeNfSuccessorV1,
  decodeNfUnitV1,
  encodeNfSuccessorV1,
  encodeNfUnitV1,
  nfUnitDeltaV1,
  moduleStatements,
  type DecodedNfUnitV1,
  type NfUnitDeltaV1,
  NO_CATALOG_RECORDS_V1,
} from "@karst/nf-core";
import { normalizeProjectModules } from "@karst/nf-transform";
import type { NfUnitId } from "@karst/atlas";
import { deriveAuthenticatedAuthoredSiteRoster } from "../../authoring/src/authored-site-occurrences";
import { prepareApplicationClient } from "../src/compile/application-interpreter";

const PROJECT_ID = `npr2_b3:${"a".repeat(32)}` as const;
const MAIN =
  'import { Board } from "./cards";\nexport default function App() { return <main><Board /></main>; }\n';
const CARDS = `import { createSignal } from "solid-js";
const TITLE = "Cards";
export function Card(props: { n: number }) { return <article class="card"><h2>Card {props.n}</h2><p>body</p></article>; }
export function Board() { const [n] = createSignal(1); return <section><h1>{TITLE}</h1><Card n={n()} /><Card n={2} /></section>; }
`;

async function unitOf(cards: string): Promise<DecodedNfUnitV1 & { readonly bytes: Uint8Array }> {
  const project = await normalizeProjectModules(
    [
      { path: "app/main.tsx", source: MAIN },
      { path: "app/cards.tsx", source: cards },
    ],
    { catalogRecords: NO_CATALOG_RECORDS_V1, admitsVehicleSpecifier: () => true },
  );
  const roster = deriveAuthenticatedAuthoredSiteRoster(project, {
    sessionId: "session",
    walEpoch: "epoch",
    seq: 0,
    projectId: PROJECT_ID,
  });
  const prepared = prepareApplicationClient({
    project,
    defaults: {
      defaultExecutor: { client: "interpreter", server: "interpreter" },
      interpreterProfile: "relaxed",
    },
    ssr: false,
    entry: "app/main.tsx#App",
    transport: { declarations: [], fileRemaps: new Map(), authoredSiteRoster: roster } as never,
    installedLibraryIdOf: () => `b3:${"1".repeat(32)}`,
  });
  if (prepared === undefined) throw new Error("no NF record");
  const unit = prepared.units.get("app/cards.tsx")!;
  return { unit: unit.unit, node: unit.node, bytes: unit.bytes };
}

/** The unit a page holding `basis` builds from the delta, as the delta travels (JSON). */
function applied(basis: DecodedNfUnitV1, delta: NfUnitDeltaV1): DecodedNfUnitV1 {
  return applyNfUnitDeltaV1(basis, JSON.parse(JSON.stringify(delta)), "delta");
}

/** The basis as a page holds it: decoded from its bytes. */
const held = (unit: { readonly bytes: Uint8Array }) =>
  decodeNfUnitV1(unit.bytes, { verify: "stored" });

const EDITS: readonly (readonly [string, (source: string) => string])[] = [
  ["text", (s) => s.replace("<p>body</p>", "<p>a longer body</p>")],
  ["attribute", (s) => s.replace('class="card"', 'class="card wide"')],
  ["added declaration", (s) => `${s}export function Extra() { return <i>extra</i>; }\n`],
  [
    "removed declaration",
    (s) => s.replace('const TITLE = "Cards";\n', "").replace("{TITLE}", "Cards"),
  ],
  [
    "statement reorder",
    (s) => {
      const [head, card, board] = [
        s.slice(0, s.indexOf("export function Card")),
        s.slice(s.indexOf("export function Card"), s.indexOf("export function Board")),
        s.slice(s.indexOf("export function Board")),
      ];
      return head + board + card;
    },
  ],
  ["rename", (s) => s.replaceAll("Card(", "Tile(").replaceAll("<Card ", "<Tile ")],
  [
    "whole-module rewrite",
    () => "export function Board() { return <ol><li>one</li><li>two</li></ol>; }\n",
  ],
  // `For` sorts before `createSignal` in the keyed `imports` rows.
  [
    "keyed row before an existing key",
    (s) =>
      s
        .replace(
          'import { createSignal } from "solid-js";',
          'import { For, createSignal } from "solid-js";',
        )
        .replace("<Card n={2} />", "<For each={[2]}>{(m) => <Card n={m} />}</For>"),
  ],
  // `Zeta` precedes `Alpha` in source and follows it in declaration-name order.
  [
    "length change, names out of source order",
    (s) =>
      s
        .replace("export function Card", "const Zeta = 1;\nconst Alpha = 2;\nexport function Card")
        .replace("<p>body</p>", "<p>{Zeta}{Alpha} and more</p>"),
  ],
];

describe("interpreted unit delta", () => {
  it("rebuilds the target unit's exact bytes from its delta for each kind of edit", async () => {
    const basis = await unitOf(CARDS);
    for (const [name, edit] of EDITS) {
      const target = await unitOf(edit(CARDS));
      expect(target.bytes, name).not.toEqual(basis.bytes);
      const delta = nfUnitDeltaV1(basis, target);
      const built = applied(held(basis), delta);
      expect(encodeNfUnitV1(built.unit, built.node), name).toEqual(target.bytes);
    }
  });

  it("sends a small edit as a small delta: the changed nodes, and copy runs of the unchanged site rows", async () => {
    const basis = await unitOf(CARDS);
    const target = await unitOf(EDITS[0]![1](CARDS));
    const delta = nfUnitDeltaV1(basis, target);
    expect(canonicalJsonBytes(delta).byteLength * 3).toBeLessThan(target.bytes.byteLength);
    const copied = delta.sites
      .filter((row) => row.length === 2)
      .reduce((total, row) => total + (row[1] as number), 0);
    const literal = delta.sites.filter((row) => row.length !== 2).length;
    expect(copied + literal).toBe(target.unit.sites.length);
    // Literal: the five rows that contain the insertion (their lengths: Card's declaration, block,
    // statement, <article> and <p>) and the two whose previous row starts before it (Board's
    // declaration and block). The other eight rows are copied.
    expect(literal).toBe(7);
    expect(copied).toBe(8);
  });

  it("reuses the basis node of an unchanged declaration", async () => {
    const basis = held(await unitOf(CARDS));
    const target = await unitOf(EDITS[0]![1](CARDS));
    const built = applied(basis, nfUnitDeltaV1(basis, target));
    const [before, after] = [moduleStatements(basis.node), moduleStatements(built.node)];
    // `Board` is unchanged; `Card` holds the edit.
    const board = before.findIndex((node) => JSON.stringify(node.atoms).includes("Board"));
    expect(after[board]).toBe(before[board]);
    expect(after[board - 1]).not.toBe(before[board - 1]);
  });

  it("applies a delta to a delta-built basis: A to B to C", async () => {
    const a = await unitOf(CARDS);
    const b = await unitOf(EDITS[0]![1](CARDS));
    const c = await unitOf(EDITS[1]![1](EDITS[0]![1](CARDS)));
    const builtB = applied(held(a), nfUnitDeltaV1(a, b));
    // The issuer computes C's delta from its own B; the page applies it to the B it built.
    const builtC = applied(builtB, nfUnitDeltaV1(b, c));
    expect(encodeNfUnitV1(builtC.unit, builtC.node)).toEqual(c.bytes);
  });

  it("refuses a delta it cannot build: a dangling basis index, a forward reference, a copy run past the basis rows", async () => {
    const basis = await unitOf(CARDS);
    const delta = JSON.parse(
      JSON.stringify(nfUnitDeltaV1(basis, await unitOf(EDITS[0]![1](CARDS)))),
    ) as {
      module: { root: number; nodes: [string, string[], number[], string, number][] };
      sites: unknown[][];
    };
    const refused = (edit: (value: typeof delta) => void, field: string) => {
      const copy = structuredClone(delta);
      edit(copy);
      expect(() => applyNfUnitDeltaV1(held(basis), copy, "delta")).toThrow(`malformed at ${field}`);
    };
    refused((value) => {
      value.module.root = 1_000_000;
    }, "delta.module.root");
    const parent = delta.module.nodes.findIndex((node) => node[2].length > 0);
    refused((value) => {
      value.module.nodes[parent]![2][0] = -1 - parent;
    }, `delta.module.nodes[${parent}]`);
    const copy = delta.sites.findIndex((row) => row.length === 2);
    refused((value) => {
      value.sites[copy]![1] = 1_000_000;
    }, `delta.sites[${copy}]`);
  });

  it("builds another unit from a delta whose altered children keep their ids, which the issuer's byte check refuses", async () => {
    const basis = await unitOf(CARDS);
    const target = await unitOf(EDITS[0]![1](CARDS));
    const delta = JSON.parse(JSON.stringify(nfUnitDeltaV1(basis, target))) as {
      module: { nodes: [string, string[], number[], string, number][] };
    };
    const node = delta.module.nodes.find((row) => row[2].length >= 2 && row[2][0] !== row[2][1])!;
    node[2].reverse();
    // The page trusts the issuer and builds it; only the issuer's comparison of bytes sees it.
    const built = applyNfUnitDeltaV1(held(basis), delta, "delta");
    expect(built.node.id).toBe(target.node.id);
    expect(encodeNfUnitV1(built.unit, built.node)).not.toEqual(target.bytes);
  });

  it("refuses a unit delta against a basis unit the page does not hold", async () => {
    const basis = await unitOf(CARDS);
    const target = await unitOf(EDITS[0]![1](CARDS));
    const project = await normalizeProjectModules(
      [
        { path: "app/main.tsx", source: MAIN },
        { path: "app/cards.tsx", source: EDITS[0]![1](CARDS) },
      ],
      { catalogRecords: NO_CATALOG_RECORDS_V1, admitsVehicleSpecifier: () => true },
    );
    const roster = deriveAuthenticatedAuthoredSiteRoster(project, {
      sessionId: "session",
      walEpoch: "epoch",
      seq: 0,
      projectId: PROJECT_ID,
    });
    const prepared = prepareApplicationClient({
      project,
      defaults: {
        defaultExecutor: { client: "interpreter", server: "interpreter" },
        interpreterProfile: "relaxed",
      },
      ssr: false,
      entry: "app/main.tsx#App",
      transport: { declarations: [], fileRemaps: new Map(), authoredSiteRoster: roster } as never,
      installedLibraryIdOf: () => `b3:${"1".repeat(32)}`,
    })!;
    const id = prepared.units.get("app/cards.tsx")!.id;
    const basisId = `b3:${"9".repeat(32)}` as NfUnitId;
    const message = encodeNfSuccessorV1({
      abi: "nf-successor/6",
      projection: "client",
      basis: null,
      record: { id: prepared.id, bytes: prepared.recordBytes, parts: prepared.recordParts },
      units: [{ id, basis: basisId, delta: nfUnitDeltaV1(basis, target) }],
      correspondence: null,
      binding: { kind: "release", revision: { image: "v2" } },
    });
    expect(() =>
      decodeNfSuccessorV1(message, { verify: "issuer" }, undefined, () => undefined),
    ).toThrow("malformed at units[0].basis");
    const decoded = decodeNfSuccessorV1(message, { verify: "stored" }, undefined, (unit) =>
      unit === basisId ? held(basis) : undefined,
    );
    expect(decoded.units[0]!.node.id).toBe(target.node.id);
    expect(
      decodeNfRecordV1(prepared.recordBytes, { verify: "stored" }, prepared.recordParts).units.some(
        (row) => row.unitId === id,
      ),
    ).toBe(true);
  });
});
