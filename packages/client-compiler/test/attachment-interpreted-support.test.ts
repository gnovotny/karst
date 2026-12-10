// Attachment support of interpreted declarations (`interpreted-attachment-support.ts`), answered
// on demand from the client NF record: against the compiled (ESM) tables of the same source for
// every shape both executors can express, every refusal on interpreted bases, the shapes only one
// executor supports, binding facts at the anchor, and answers computed once per provider.
import { describe, expect, it } from "vitest";
import { normalizeProjectModules } from "@karst/nf-transform";
import { NO_CATALOG_RECORDS_V1, type AttachmentBindingFactV1 } from "@karst/nf-core";
import { CANONICAL_DIGEST_HEX_LENGTH } from "@karst/crypto";
import type { AuthoredSiteRef, AuthoredSiteRosterRow, SlotId } from "@karst/atlas";

import { deriveAuthenticatedAuthoredSiteRoster } from "../../authoring/src/authored-site-occurrences";
import { prepareApplicationClient } from "../src/compile/application-interpreter";
import {
  attachmentSupportFromTablesV1,
  type AttachmentSupportV1,
} from "../src/compile/attachment-support";
import { clientInputForRevision } from "../src/compile/client-input";
import { emitRevision } from "../src/compile/emit-revision";
import {
  attachmentSupportByExecutorV1,
  interpretedAttachmentSupportV1,
} from "../src/compile/interpreted-attachment-support";
import {
  frozenClientLibraryFixture,
  frozenEcosystemModuleFixture,
} from "./frozen-client-library-fixture";

const HEAD = Object.freeze({
  sessionId: "interpreted-attachment-support",
  walEpoch: "t04",
  seq: 0,
  projectId: `npr2_b3:${"1".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
});
const MAIN = "app/main.tsx";
type Sources = readonly { readonly path: string; readonly source: string }[];
type ElementRow = Extract<AuthoredSiteRosterRow, { kind: "element" }>;

async function normalized(sources: Sources) {
  const project = await normalizeProjectModules(sources, {
    catalogRecords: NO_CATALOG_RECORDS_V1,
    admitsVehicleSpecifier: () => true,
  });
  return { project, roster: deriveAuthenticatedAuthoredSiteRoster(project, HEAD) };
}

/** The interpreted provider over the client NF record prepared with attachment hooks on. */
async function interpreted(sources: Sources) {
  const { project, roster } = await normalized(sources);
  const prepared = prepareApplicationClient({
    project,
    defaults: {
      defaultExecutor: { client: "interpreter", server: "interpreter" },
      interpreterProfile: "relaxed",
      attachmentHooks: true,
    },
    ssr: false,
    entry: `${MAIN}#App`,
    installedLibraryIdOf: (specifier: string) => `b3:lib-${specifier}`,
    transport: { declarations: [], fileRemaps: new Map(), authoredSiteRoster: roster } as never,
  });
  if (prepared === undefined) throw new Error("NF record absent");
  return { support: interpretedAttachmentSupportV1(prepared.units), roster, prepared };
}

/** The compiled provider over the ESM support tables of the same sources. */
async function compiled(sources: Sources) {
  const { project, roster } = await normalized(sources);
  const input = clientInputForRevision({
    routing: undefined,
    project,
    projectId: "interpreted-attachment-support",
    authoredSiteRoster: roster,
    attachmentHooks: true,
  });
  const library = await frozenClientLibraryFixture();
  const ecosystem = await frozenEcosystemModuleFixture();
  const output = await emitRevision(
    input,
    Object.assign(async () => ecosystem, { library }),
  );
  const tables = output.attachmentSupport!;
  return { support: attachmentSupportFromTablesV1(tables), tables, roster };
}

const nameOf = (row: ElementRow): string => {
  const head = row.head;
  return head.kind === "intrinsic"
    ? head.tag
    : head.kind === "fragment"
      ? "<>"
      : head.kind === "control-flow"
        ? head.binding
        : head.kind === "lexical"
          ? head.name
          : head.binding.localName;
};

/** The element rows of module-level declarations, in roster order. */
const anchorsOf = (rows: readonly AuthoredSiteRosterRow[]): ElementRow[] =>
  rows.filter(
    (row): row is ElementRow => row.kind === "element" && row.ref.container.kind === "declaration",
  );

/** `name → before/after/handlers` and the host, as one comparable row. */
function verdict(support: AttachmentSupportV1, row: ElementRow): string[] {
  const answer = support.anchor(row.ref);
  if ("refused" in answer) return [nameOf(row), `unavailable:${answer.refused}`];
  const position = (value: typeof answer.before) =>
    "placement" in value ? value.placement : `refused:${value.refused}`;
  return [
    nameOf(row),
    position(answer.before),
    position(answer.after),
    ...answer.handlers.map((handler) =>
      "refused" in handler ? `${handler.event}=refused:${handler.refused}` : handler.event,
    ),
    answer.host === null ? "host:none" : `host:${answer.host.siteId}`,
  ];
}

/** Binding facts without addresses: name, kind, setter and binder position. */
const facts = (bindings: readonly AttachmentBindingFactV1[] | undefined) =>
  bindings?.map((row) => [row.name, row.kind, row.assignable, row.position.join(" ")]);

/** Both providers' verdict and scope for every anchor of `sources`, side by side. */
async function both(sources: Sources) {
  const [esm, nf] = await Promise.all([compiled(sources), interpreted(sources)]);
  return anchorsOf(esm.roster.rows).map((row) => ({
    row,
    esm: verdict(esm.support, row),
    nf: verdict(nf.support, row),
    esmScope: facts(esm.support.scope(row.ref)),
    nfScope: facts(nf.support.scope(row.ref)),
  }));
}

const CARD = { path: "app/card.tsx", source: `export const Card = () => <p><b>card</b></p>;\n` };

/** Shapes both executors express: static siblings, a parent tail, holes, a keyed `For` row host. */
const SHARED: Sources = [
  {
    path: MAIN,
    source: `import { createSignal, For, Show } from "solid-js";
import { Card } from "./card";
export function App(props: { rows: string[]; label: string }) {
  const [editing, setEditing] = createSignal(false);
  const edit = () => setEditing(true);
  return <main>
    <section><h1>Title</h1><p>{props.label}</p><button onClick={edit}>Edit</button></section>
    <table><tbody><For each={props.rows}>{(row, index) => <tr><td>{row}</td><td><button onClick={edit}>Edit</button>{index()}</td></tr>}</For></tbody></table>
    <div><Show when={editing()}><>a<b>frag</b></></Show><Card /><a>z</a></div>
    <section><template><b>inert</b></template><i>live</i></section>
    <footer><em onMouseEnter={() => setEditing(false)}>t</em>{props.label}</footer>
    <ul><li>{props.label}<button>Go</button></li></ul>
  </main>;
}
export function Twin(props: { rows: string[] }) {
  return <ol><For each={props.rows}>{(row) => <li><b>{row}</b></li>}{(row) => <li><i>{row}</i></li>}</For></ol>;
}
`,
  },
  CARD,
];

describe("interpreted attachment support against compiled tables", () => {
  it("gives equal verdicts and binding facts for every shape both executors express", async () => {
    const rows = await both(SHARED);
    expect(rows.map((row) => row.nf)).toEqual(rows.map((row) => row.esm));
    for (const row of rows) expect(row.nfScope, row.nf.join(" ")).toEqual(row.esmScope);
    // The corpus reaches every category: supported positions on both hosts and refusals.
    expect(rows.map((row) => row.nf.slice(0, 3))).toEqual([
      ["main", "refused:value-position", "refused:value-position"],
      ["section", "static-sibling", "static-sibling"],
      ["h1", "static-sibling", "static-sibling"],
      ["p", "static-sibling", "static-sibling"],
      ["button", "static-sibling", "parent-tail"],
      ["table", "static-sibling", "static-sibling"],
      ["tbody", "static-sibling", "parent-tail"],
      ["For", "refused:marker-less-insert", "refused:marker-less-insert"],
      ["tr", "refused:value-position", "refused:value-position"],
      ["td", "static-sibling", "static-sibling"],
      ["td", "static-sibling", "parent-tail"],
      ["button", "static-sibling", "static-sibling"],
      ["div", "static-sibling", "static-sibling"],
      ["Show", "refused:value-position", "refused:value-position"],
      ["<>", "refused:value-position", "refused:value-position"],
      ["b", "refused:fragment-sibling", "refused:fragment-sibling"],
      ["Card", "refused:value-position", "refused:value-position"],
      ["a", "static-sibling", "parent-tail"],
      ["section", "static-sibling", "static-sibling"],
      ["template", "static-sibling", "static-sibling"],
      ["b", "refused:template-content", "refused:template-content"],
      ["i", "static-sibling", "parent-tail"],
      ["footer", "static-sibling", "static-sibling"],
      ["em", "static-sibling", "static-sibling"],
      ["ul", "static-sibling", "parent-tail"],
      ["li", "static-sibling", "parent-tail"],
      ["button", "static-sibling", "parent-tail"],
      ["p", "refused:value-position", "refused:value-position"],
      ["b", "static-sibling", "parent-tail"],
      // A `For` with two row callbacks: neither is a host (the shared row would name two).
      ["ol", "refused:value-position", "refused:value-position"],
      ["For", "refused:marker-less-insert", "refused:marker-less-insert"],
      ["li", "refused:no-owner-scope", "refused:no-owner-scope"],
      ["b", "refused:no-owner-scope", "refused:no-owner-scope"],
      ["li", "refused:no-owner-scope", "refused:no-owner-scope"],
      ["i", "refused:no-owner-scope", "refused:no-owner-scope"],
    ]);
    // A keyed `For` row's parameters are addressable through the `For` element's row.
    const rowButton = rows[11]!;
    expect(rowButton.nfScope?.slice(0, 2)).toEqual([
      ["row", "parameter", false, "p0"],
      ["index", "parameter", false, "p1"],
    ]);
  }, 120_000);

  it("differ only where one executor's restriction does not apply to the other", async () => {
    const source = `import { createSignal, Show } from "solid-js";
export function App(props: { items: string[]; on: boolean; rest: object }) {
  const [editing, setEditing] = createSignal(false);
  const select = (id: number) => setEditing(id > 0);
  const LABEL = "x";
  const cell = () => <i>helper</i>;
  if (props.on) {
    const mode = props.items.length;
    return <ul><li>{mode}</li><li>c</li></ul>;
  }
  return <main>
    <ol>{props.items.map((item) => <li><button>{item}</button><i>{cell()}</i></li>)}</ol>
    <div {...props.rest}><b>x</b></div>
    <span {...props.rest} onClick={() => select(1)}>s</span>
    <p><button onClick={[select, 1]}>t</button></p>
    <p><Show when={editing()}>{(on) => <div><b>{String(on())}</b></div>}</Show></p>
    <nav><a>x</a>{LABEL}</nav>
  </main>;
}
`;
    const rows = await both([{ path: MAIN, source }]);
    const differences = rows
      .filter((row) => JSON.stringify(row.esm) !== JSON.stringify(row.nf))
      .map((row) => ({ esm: row.esm.slice(0, -1), nf: row.nf.slice(0, -1) }));
    expect(differences).toEqual([
      // A function inside the host: ESM registers at the host body top, where it cannot reach it.
      {
        esm: ["i", "refused:no-owner-scope", "refused:no-owner-scope"],
        nf: ["i", "refused:value-position", "refused:value-position"],
      },
      // A nested block declaring a binding.
      {
        esm: ["ul", "refused:no-owner-scope", "refused:no-owner-scope"],
        nf: ["ul", "refused:value-position", "refused:value-position"],
      },
      {
        esm: ["li", "refused:no-owner-scope", "refused:no-owner-scope"],
        nf: ["li", "static-sibling", "static-sibling"],
      },
      {
        esm: ["li", "refused:no-owner-scope", "refused:no-owner-scope"],
        nf: ["li", "static-sibling", "parent-tail"],
      },
      // An arbitrary callback: placement only; the callback's root stays a value position.
      {
        esm: ["li", "refused:no-owner-scope", "refused:no-owner-scope"],
        nf: ["li", "refused:value-position", "refused:value-position"],
      },
      {
        esm: ["button", "refused:no-owner-scope", "refused:no-owner-scope"],
        nf: ["button", "static-sibling", "static-sibling"],
      },
      {
        esm: ["i", "refused:no-owner-scope", "refused:no-owner-scope"],
        nf: ["i", "static-sibling", "parent-tail"],
      },
      // The anchor's own spread supports its insert positions; a handler on it refuses.
      {
        esm: ["div", "refused:spread", "refused:spread"],
        nf: ["div", "static-sibling", "static-sibling"],
      },
      {
        esm: ["span", "refused:spread", "refused:spread", "onClick=refused:spread"],
        nf: ["span", "static-sibling", "static-sibling", "onClick=refused:spread"],
      },
      // A tuple handler is replaceable with `fn`'s native arguments.
      {
        esm: ["button", "static-sibling", "parent-tail", "onClick=refused:tuple-handler"],
        nf: ["button", "static-sibling", "parent-tail", "onClick"],
      },
      // Hosts are component bodies and keyed `For` rows only.
      {
        esm: ["div", "refused:value-position", "refused:value-position"],
        nf: ["div", "refused:control-flow-host", "refused:control-flow-host"],
      },
      {
        esm: ["b", "static-sibling", "parent-tail"],
        nf: ["b", "refused:control-flow-host", "refused:control-flow-host"],
      },
      // A confident expression sibling folds by value.
      {
        esm: ["a", "static-sibling", "static-sibling"],
        nf: ["a", "refused:confident-sibling", "refused:confident-sibling"],
      },
    ]);
    // The callback's binder has no row: a dependency on it refuses `unaddressable`.
    const mapped = rows.find((row) => row.nf[0] === "button" && row.nf[1] === "static-sibling")!;
    const scope = (await interpreted([{ path: MAIN, source }])).support.scope(mapped.row.ref)!;
    expect(scope.find((row) => row.name === "item")).toMatchObject({
      site: null,
      kind: "parameter",
    });
    expect(scope.map((row) => row.name)).toEqual(
      expect.arrayContaining(["editing", "select", "props"]),
    );
  }, 120_000);
});

describe("interpreted attachment refusals", () => {
  it("refuse two authored attributes lowering to one DOM event, and a child property's children", async () => {
    const source = `export function App(props: { go: () => void; html: string }) {
  return <main><p><button onClick={props.go} onCLICK={() => props.go()}>x</button></p><ul><li innerHTML={props.html}><b>y</b></li></ul></main>;
}
`;
    const rows = await both([{ path: MAIN, source }]);
    expect(rows.map((row) => row.nf.slice(0, -1))).toEqual([
      ["main", "refused:value-position", "refused:value-position"],
      ["p", "static-sibling", "static-sibling"],
      [
        "button",
        "static-sibling",
        "parent-tail",
        "onClick=refused:unsupported-handler",
        "onCLICK=refused:unsupported-handler",
      ],
      ["ul", "static-sibling", "parent-tail"],
      ["li", "static-sibling", "parent-tail"],
      ["b", "refused:child-property", "refused:child-property"],
    ]);
    // ESM refuses the same handlers as a compiled shape (two operands for one event).
    expect(rows[2]!.esm).toContain("onClick=refused:compiled-shape");
    expect(rows.filter((row) => row !== rows[2]).map((row) => row.esm)).toEqual(
      rows.filter((row) => row !== rows[2]).map((row) => row.nf),
    );
  }, 120_000);

  it("answer the bindings visible at the anchor: an inner block binding shadows an outer one", async () => {
    const source = `export function App(props: { on: boolean }) {
  const label = "outer";
  let count = 0;
  if (props.on) {
    const label = props.on ? "inner" : "other";
    return <ul><li>{label}</li><li>{count}</li></ul>;
  }
  return <p>{label}</p>;
}
`;
    const { support, roster } = await interpreted([{ path: MAIN, source }]);
    const li = anchorsOf(roster.rows).filter((row) => nameOf(row) === "li")[0]!;
    const scope = support.scope(li.ref)!;
    expect(facts(scope)).toEqual([
      ["label", "const-value", false, "d0"],
      ["props", "parameter", false, "p0"],
      ["count", "let", true, "d0"],
    ]);
    // The innermost `label` is the block's declaration row, not the component's.
    const inner = roster.rows.find(
      (row) => row.kind === "declaration" && row.ref.siteId === scope[0]!.site?.siteId,
    );
    expect(inner?.occurrencePath.length).toBeGreaterThan(3);
    // An anchor without a supported operation has no host and no scope.
    const p = anchorsOf(roster.rows).find((row) => nameOf(row) === "p")!;
    expect(support.anchor(p.ref)).toMatchObject({ host: null });
    expect(support.scope(p.ref)).toBeUndefined();
  }, 120_000);

  it("answer unavailable outside interpreted declarations", async () => {
    const { support, roster } = await interpreted([
      { path: MAIN, source: `export function App() { return <main><b>x</b></main>; }\n` },
    ]);
    const b = anchorsOf(roster.rows).find((row) => nameOf(row) === "b")!;
    const elsewhere = (localName: string): AuthoredSiteRef =>
      ({
        ...b.ref,
        container: {
          kind: "declaration",
          declaration: { scope: "module", modulePath: "app/other.tsx", localName },
        },
      }) as AuthoredSiteRef;
    expect(support.anchor(elsewhere("Other"))).toEqual({ refused: "no-support-table" });
    expect(support.anchor({ ...b.ref, siteId: "s99" } as AuthoredSiteRef)).toEqual({
      refused: "unknown-anchor",
    });
    expect(
      support.anchor({
        ...b.ref,
        container: { kind: "module", modulePath: MAIN },
      } as AuthoredSiteRef),
    ).toEqual({ refused: "no-declaration" });
    expect(support.declares(`${MAIN}#App` as SlotId)).toBe(true);
    expect(support.declares("app/other.tsx#Other" as SlotId)).toBe(false);
  }, 120_000);
});

describe("interpreted attachment answers", () => {
  it("are computed once per anchor and provider, and a mixed base answers each declaration from its own executor", async () => {
    const counts = new Map<string, number>();
    const global = globalThis as { __karstWorkSinkV1?: unknown };
    const previous = global.__karstWorkSinkV1;
    global.__karstWorkSinkV1 = {
      count: (name: string, amount: number) => counts.set(name, (counts.get(name) ?? 0) + amount),
      span: () => {},
      mark: () => {},
    };
    try {
      const sources = [
        {
          path: MAIN,
          source: `import { Card } from "./card";\nexport function App() { return <main><b>x</b><Card /></main>; }\n`,
        },
        { ...CARD, source: `"use esm";\n${CARD.source}` },
      ];
      const nf = await interpreted(sources);
      const esm = await compiled(sources);
      const answered = () => counts.get("attachment-support.interpreted.answer") ?? 0;
      expect(answered()).toBe(0);
      const b = anchorsOf(nf.roster.rows).find(
        (row) =>
          nameOf(row) === "b" &&
          row.ref.container.kind === "declaration" &&
          (row.ref.container.declaration as { localName: string }).localName === "App",
      )!;
      nf.support.anchor(b.ref);
      nf.support.scope(b.ref);
      nf.support.anchor(b.ref);
      expect(answered()).toBe(1);
      // A second provider (another revision's record) computes its own answer.
      const second = await interpreted(sources);
      second.support.anchor(b.ref);
      expect(answered()).toBe(2);

      // Mixed: `App` is interpreted, `Card` (`"use esm"`) compiled; the owner compiles only
      // `Card`, so only its table exists. Each declaration is answered by its own provider.
      const tables = new Map([...esm.tables].filter(([slot]) => slot === "app/card.tsx#Card"));
      const compiledOnly = attachmentSupportFromTablesV1(tables);
      const mixed = attachmentSupportByExecutorV1(compiledOnly, tables, nf.support);
      const cardB = anchorsOf(esm.roster.rows).find(
        (row) =>
          nameOf(row) === "b" &&
          row.ref.container.kind === "declaration" &&
          (row.ref.container.declaration as { localName: string }).localName === "Card",
      )!;
      expect(mixed.anchor(cardB.ref)).toBe(compiledOnly.anchor(cardB.ref));
      expect(mixed.anchor(cardB.ref)).toMatchObject({ after: { placement: "parent-tail" } });
      expect(nf.support.anchor(cardB.ref)).toEqual({ refused: "no-support-table" });
      expect(mixed.anchor(b.ref)).toBe(nf.support.anchor(b.ref));
      expect(compiledOnly.anchor(b.ref)).toEqual({ refused: "no-support-table" });
      // Without the interpreted provider, interpreted declarations stay unsupported.
      expect(attachmentSupportByExecutorV1(compiledOnly, tables, undefined).anchor(b.ref)).toEqual({
        refused: "no-support-table",
      });
    } finally {
      if (previous === undefined) delete global.__karstWorkSinkV1;
      else global.__karstWorkSinkV1 = previous;
    }
  }, 120_000);
});
