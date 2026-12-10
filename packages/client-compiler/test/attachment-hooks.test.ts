// Dormant attachment hooks in emitted DOM output, their
// support facts, and the identity of everything with the setting off.
import { transformSync, type NodePath, type types as t } from "@babel/core";
import { describe, expect, it } from "vitest";
import { normalizeProjectModules } from "@karst/nf-transform";
import { CANONICAL_DIGEST_HEX_LENGTH } from "@karst/crypto";
import type { AuthoredSiteRef, SlotId } from "@karst/atlas";
import { deriveAuthenticatedAuthoredSiteRoster } from "../../authoring/src/authored-site-occurrences";
import { deriveProject } from "../../authoring/src/project-derive";
import {
  emitAttachmentHooks,
  type AttachmentAnchorPlanV1,
  type AttachmentSupportTableV1,
} from "../src/compile/attachment-hooks";
import { attachmentOperationSupportV1 } from "../src/compile/attachment-support";
import { clientInputForRevision } from "../src/compile/client-input";
import { restoreClientCompileJobsV1 } from "../src/compile/compile-job-restore";
import { emitRevision } from "../src/compile/emit-revision";
import { clientCompiledOwnerCompileUnitV1 } from "../src/compile/emit-revision-core";
import { transformDeclaration } from "../src/compile/identity-transform";
import { CLIENT_METHODS } from "../src/compile/merge-job";
import {
  attachNativeUiServerUnitsV1,
  composeNativeUiEmissionV1,
} from "../src/compile/ui-server-revision";
import {
  frozenClientLibraryFixture,
  frozenEcosystemModuleFixture,
} from "./frozen-client-library-fixture";
import { NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";

const HEAD = Object.freeze({
  sessionId: "attachment-hooks",
  walEpoch: "t03",
  seq: 0,
  projectId: `npr2_b3:${"1".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
});
const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
const hex = (bytes: Uint8Array | undefined) =>
  bytes === undefined ? "" : Buffer.from(bytes).toString("hex");

/** Every placement case and refusal reason authored JSX reaches through the installed backend. */
const ROWS = `import { createSignal, For, Show } from "solid-js";
import { Card } from "./card";
export default function Rows(props: { rows: string[] }) {
  let count = 0;
  const [editing, setEditing] = createSignal(false);
  const edit = () => setEditing(true);
  const cell = () => <i>helper</i>;
  return <table><tbody><For each={props.rows}>{(row) => <tr><td>{row}</td><td><button onClick={edit}>Edit</button></td></tr>}</For></tbody>
    <tfoot><tr><td {...props}><b>x</b></td><td><em onMouseEnter={() => setEditing(false)}>t</em>{cell()}</td>
    <td><Show when={editing()}><>a<b>frag</b></></Show><Card /><a>z</a></td></tr></tfoot></table>;
}
`;
const CARD = `export const Card = () => <p><b>card</b></p>;\n`;
const SOURCES = [
  { path: "app/rows.tsx", source: ROWS },
  { path: "app/card.tsx", source: CARD },
];

async function emit(
  sources: readonly { path: string; source: string }[],
  attachmentHooks?: boolean,
  runtimeTracking?: boolean,
) {
  const project = await normalizeProjectModules(sources, {
    catalogRecords: NO_CATALOG_RECORDS_V1,
    admitsVehicleSpecifier: () => true,
  });
  const roster = deriveAuthenticatedAuthoredSiteRoster(project, HEAD);
  const input = clientInputForRevision({
    routing: undefined,
    project,
    projectId: "attachment-hooks",
    authoredSiteRoster: roster,
    ...(attachmentHooks === undefined ? {} : { attachmentHooks }),
    ...(runtimeTracking === undefined ? {} : { runtimeTracking }),
  });
  const library = await frozenClientLibraryFixture();
  const ecosystem = await frozenEcosystemModuleFixture();
  const builder = Object.assign(async () => ecosystem, { library });
  return { input, roster, builder, output: await emitRevision(input, builder) };
}

/** `head → before/after/handlers` per anchor row, in roster order. */
function described(
  table: AttachmentSupportTableV1,
  roster: Awaited<ReturnType<typeof emit>>["roster"],
) {
  const heads = new Map(
    roster.rows.flatMap((row) =>
      row.kind === "element" ? [[JSON.stringify(row.ref), row.head] as const] : [],
    ),
  );
  return table.anchors.map((row) => {
    const head = heads.get(JSON.stringify(row.ref))!;
    const name =
      head.kind === "intrinsic"
        ? head.tag
        : head.kind === "fragment"
          ? "<>"
          : head.kind === "control-flow"
            ? head.binding
            : head.kind === "lexical"
              ? head.name
              : head.binding.localName;
    const position = (support: typeof row.before) =>
      "placement" in support ? support.placement : `refused:${support.refused}`;
    return [
      name,
      position(row.before),
      position(row.after),
      ...row.handlers.map(
        (handler) =>
          `${handler.event}=${"handler" in handler ? handler.handler : `refused:${handler.refused}`}`,
      ),
    ];
  });
}

describe("attachment hooks on", () => {
  it("emit one registration per host, retained elements and handler dispatchers into DOM output", async () => {
    const { output } = await emit(SOURCES, true);
    const code = decode(output.cold.bytes);
    expect(code).toContain("client._$attach, client._$track)");
    // The component body host captures every visible binding lazily; only `let` gets a setter.
    expect(code).toMatch(
      /const (_attach0\$\w+) = _\$attach\("app\/rows\.tsx#Rows", 0, \(\) => \(\{\n\s+get props\(\) \{\n\s+return props;\n\s+\},\n\s+get count\(\) \{\n\s+return count;\n\s+\},\n\s+set count\((_v\$\w+)\) \{\n\s+count = \2;\n\s+\},\n\s+get editing\(\)/,
    );
    expect(code).not.toMatch(/set (editing|setEditing|edit|cell|props)\(/);
    // The native row callback is its own host, with the row binding innermost.
    expect(code).toMatch(
      /children: row => \{\n\s+const (_attach1\$\w+) = _\$attach\("app\/rows\.tsx#Rows", 1, \(\) => \(\{\n\s+get row\(\)/,
    );
    expect(code).toMatch(
      /(_el\$\d+)\._\$\$click = _attach1\$\w+\.h\(0, edit\);\n\s+_attach1\$\w+\.e\(2, \1\);/,
    );
    expect(code).toMatch(
      /\.addEventListener\("mouseenter", _attach0\$\w+\.h\(0, \(\) => setEditing\(false\)\)\)/,
    );
    // A concise row callback became a block body above; a host with no bindings captures nothing.
    // `Card` is an arrow component and stays an arrow.
    expect(code).toMatch(
      /const Card\$\w+ = \(\) => \{\n\s+const _attach0\$\w+ = _\$attach\("app\/card\.tsx#Card", 0, \(\) => \(\{\}\)\);/,
    );
    // No correlation marker survives.
    expect(code).not.toContain("__karstAnchor");
  }, 120_000);

  it("derive the support of every authored site from the compiled output", async () => {
    const { output, roster } = await emit(SOURCES, true);
    expect([...output.attachmentSupport!.keys()]).toEqual([
      "app/card.tsx#Card",
      "app/rows.tsx#Rows",
    ]);
    expect(
      described(output.attachmentSupport!.get("app/card.tsx#Card" as SlotId)!, roster),
    ).toEqual([
      ["p", "refused:value-position", "refused:value-position"],
      ["b", "static-sibling", "parent-tail"],
    ]);
    expect(
      described(output.attachmentSupport!.get("app/rows.tsx#Rows" as SlotId)!, roster),
    ).toEqual([
      ["i", "refused:no-owner-scope", "refused:no-owner-scope"],
      ["table", "refused:value-position", "refused:value-position"],
      ["tbody", "static-sibling", "static-sibling"],
      ["For", "refused:marker-less-insert", "refused:marker-less-insert"],
      ["tr", "refused:value-position", "refused:value-position"],
      ["td", "static-sibling", "static-sibling"],
      ["td", "static-sibling", "parent-tail"],
      ["button", "static-sibling", "parent-tail", "onClick=0"],
      ["tfoot", "static-sibling", "parent-tail"],
      ["tr", "static-sibling", "parent-tail"],
      ["td", "refused:spread", "refused:spread"],
      ["b", "refused:spread", "refused:spread"],
      ["td", "static-sibling", "static-sibling"],
      ["em", "static-sibling", "static-sibling", "onMouseEnter=0"],
      ["td", "static-sibling", "parent-tail"],
      ["Show", "refused:value-position", "refused:value-position"],
      ["<>", "refused:value-position", "refused:value-position"],
      ["b", "refused:fragment-sibling", "refused:fragment-sibling"],
      ["Card", "refused:value-position", "refused:value-position"],
      ["a", "static-sibling", "parent-tail"],
    ]);
    const rows = output.attachmentSupport!.get("app/rows.tsx#Rows" as SlotId)!.anchors;
    const button = rows[7]!;
    expect([button.host, button.element]).toEqual([1, 2]);
    expect(attachmentOperationSupportV1(button, "insert-after")).toEqual({
      placement: "parent-tail",
    });
    expect(attachmentOperationSupportV1(button, "replace-handler", "onClick")).toEqual({
      event: "onClick",
    });
    expect(button.handlers).toEqual([{ event: "onClick", handler: 0 }]);
    expect(attachmentOperationSupportV1(rows[11]!, "insert-before")).toEqual({
      code: "KST_ATTACHMENT_ANCHOR_POSITION_UNSUPPORTED",
      fault: "user",
      repairId: "choose-supported-attachment-anchor",
      params: { anchor: rows[11]!.ref, operation: "insert-before", event: null, reason: "spread" },
    });
    expect(attachmentOperationSupportV1(button, "replace-handler", "onInput")).toMatchObject({
      code: "KST_ATTACHMENT_ANCHOR_POSITION_UNSUPPORTED",
      params: { reason: "unsupported-handler" },
    });
    // The tables are part of the executable owner authority the base witness covers.
    const off = await emit(SOURCES, false);
    for (const [index, owner] of output.linkOwners.entries()) {
      expect(decode(owner.authorityBytes)).toContain('"attachmentSupport"');
      expect(owner.authorityId).not.toBe(off.output.linkOwners[index]!.authorityId);
    }
  }, 120_000);

  it("judge SVG templates from the element the backend actually clones", async () => {
    // `template(html, 2)` wraps the fragment in `<svg>`; the clone root is the wrapper's child.
    const source = `import { For } from "solid-js";
export function Chart(props: { w: number }) { return <g><circle r={1} /><rect width={props.w} /></g>; }
export default function Plot(props: { rows: string[] }) {
  return <svg><For each={props.rows}>{(r) => <g><text>{r}</text><circle r={2} /></g>}</For></svg>;
}
`;
    const { output, roster } = await emit([{ path: "app/chart.tsx", source }], true);
    expect(decode(output.cold.bytes)).toMatch(/_\$template\(`<svg><g>/);
    expect(
      described(output.attachmentSupport!.get("app/chart.tsx#Chart" as SlotId)!, roster),
    ).toEqual([
      ["g", "refused:value-position", "refused:value-position"],
      ["circle", "static-sibling", "static-sibling"],
      ["rect", "static-sibling", "parent-tail"],
    ]);
    expect(
      described(output.attachmentSupport!.get("app/chart.tsx#Plot" as SlotId)!, roster),
    ).toEqual([
      ["svg", "refused:value-position", "refused:value-position"],
      ["For", "refused:marker-less-insert", "refused:marker-less-insert"],
      ["g", "refused:value-position", "refused:value-position"],
      ["text", "static-sibling", "static-sibling"],
      ["circle", "static-sibling", "parent-tail"],
    ]);
  }, 120_000);

  it("support anchors in a binding-free nested block and refuse block-scoped or template content", async () => {
    const source = `export function Maybe(props: { on: boolean; label: string }) {
  if (props.on) {
    return <ul><li>a</li><li>b</li></ul>;
  }
  if (props.label === "") {
    const label = "none";
    return <ul><li>{label}</li><li>c</li></ul>;
  }
  return <section><template><b>inert</b></template><i>live</i></section>;
}
`;
    const { output, roster } = await emit([{ path: "app/maybe.tsx", source }], true);
    expect(
      described(output.attachmentSupport!.get("app/maybe.tsx#Maybe" as SlotId)!, roster),
    ).toEqual([
      ["ul", "refused:value-position", "refused:value-position"],
      ["li", "static-sibling", "static-sibling"],
      ["li", "static-sibling", "parent-tail"],
      ["ul", "refused:no-owner-scope", "refused:no-owner-scope"],
      ["li", "refused:no-owner-scope", "refused:no-owner-scope"],
      ["li", "refused:no-owner-scope", "refused:no-owner-scope"],
      ["section", "refused:value-position", "refused:value-position"],
      ["template", "static-sibling", "static-sibling"],
      ["b", "refused:template-content", "refused:template-content"],
      ["i", "static-sibling", "parent-tail"],
    ]);
  }, 120_000);

  it("refuse anchors in a control element's row callbacks when it has more than one", async () => {
    // Both callbacks would share the element's row as their host identity, so neither is a host.
    const source = `import { createSignal, Show } from "solid-js";
export function Two(props: { item?: { name: string }; on: boolean }) {
  const [sel, setSel] = createSignal("");
  const b = "outer";
  return <div><Show when={props.item}>{(a) => <i onClick={() => setSel(a().name)}>{b}</i>}{(b) => <u onClick={() => setSel(b().name)}>u</u>}</Show><Show when={props.on}>{(one) => <s onClick={() => setSel(String(one()))}>s</s>}</Show></div>;
}
`;
    const { output, roster } = await emit([{ path: "app/two.tsx", source }], true);
    const table = output.attachmentSupport!.get("app/two.tsx#Two" as SlotId)!;
    expect(described(table, roster)).toEqual([
      ["div", "refused:value-position", "refused:value-position"],
      ["Show", "refused:value-position", "refused:value-position"],
      ["i", "refused:no-owner-scope", "refused:no-owner-scope", "onClick=refused:no-owner-scope"],
      ["u", "refused:no-owner-scope", "refused:no-owner-scope", "onClick=refused:no-owner-scope"],
      ["Show", "refused:value-position", "refused:value-position"],
      ["s", "refused:value-position", "refused:value-position", "onClick=0"],
    ]);
    // The single callback of the second `Show` is the only row host; its parameter is `one`.
    expect(table.hosts.map((host) => host.bindings.map((binding) => binding.name))).toEqual([
      ["one", "props", "sel", "setSel", "b"],
    ]);
  }, 120_000);

  it("compute NF binding facts only for compile jobs that miss the job store", async () => {
    const source = (label: string) => `import { createSignal } from "solid-js";
export function Stable(props: { n: number }) {
  const [a, setA] = createSignal(0);
  return <p onClick={() => setA(props.n)}>{a()}</p>;
}
export default function Edited(props: { n: number }) {
  const [b, setB] = createSignal(0);
  return <p onClick={() => setB(props.n)}>${label}{b()}</p>;
}
`;
    const observed = async (run: () => Promise<unknown>) => {
      const counts = new Map<string, number>();
      const global = globalThis as { __karstWorkSinkV1?: unknown };
      global.__karstWorkSinkV1 = {
        count: (name: string, amount: number) => counts.set(name, (counts.get(name) ?? 0) + amount),
        span: (name: string) => counts.set(name, (counts.get(name) ?? 0) + 1),
        mark: () => undefined,
      };
      try {
        await run();
      } finally {
        delete global.__karstWorkSinkV1;
      }
      return {
        issued: counts.get("client-executor.compile-jobs.issued") ?? 0,
        facts: counts.get("client-executor.compile-jobs.attachment-facts") ?? 0,
      };
    };
    const label = `cold-${Date.now()}`;
    const path = "app/facts-on-miss.tsx";
    let first!: Awaited<ReturnType<typeof emit>>;
    expect(
      await observed(async () => (first = await emit([{ path, source: source(label) }], true))),
    ).toEqual({
      issued: 2,
      facts: 2,
    });
    // A warm re-emission reuses both outputs and computes no facts.
    expect(await observed(() => emitRevision(first.input, first.builder))).toEqual({
      issued: 0,
      facts: 0,
    });
    // An edit to one declaration computes the facts of that declaration only.
    expect(await observed(() => emit([{ path, source: source(`${label}-edit`) }], true))).toEqual({
      issued: 1,
      facts: 1,
    });
  }, 120_000);

  it("leave the server module unchanged", async () => {
    const serverOf = async (attachmentHooks: boolean) => {
      const { input, roster, builder, output } = await emit(SOURCES, attachmentHooks);
      await attachNativeUiServerUnitsV1({
        revision: input,
        owners: output.linkOwners,
        ecosystemBuilder: builder,
      });
      const { server } = await composeNativeUiEmissionV1({
        owners: output.linkOwners,
        entry: input.entry,
        entryCarrier: input.entryCarrier ?? input.entry,
        sourceRoster: roster,
        browser: output,
        runtimeSpecifier: "./ui-runtime.js",
      });
      return decode(server.module.bytes);
    };
    const [off, on] = await Promise.all([serverOf(false), serverOf(true)]);
    expect(on).not.toContain("_$attach");
    expect(on).toBe(off);
  }, 120_000);
});

describe("attachment hooks off", () => {
  it("emit nothing and keep bytes, compile units and owner authority of an omitted setting", async () => {
    const [omitted, off, on] = await Promise.all([
      emit(SOURCES),
      emit(SOURCES, false),
      emit(SOURCES, true),
    ]);
    for (const run of [omitted, off]) {
      const code = decode(run.output.cold.bytes);
      expect(code).not.toContain("_$attach");
      expect(code).not.toContain("_attach0$");
      expect(run.output.attachmentSupport).toBeUndefined();
      expect(run.input.attachmentHooks).toBeUndefined();
    }
    expect(off.output.cold.hash).toBe(omitted.output.cold.hash);
    expect(hex(off.output.cold.bytes)).toBe(hex(omitted.output.cold.bytes));
    expect(
      off.output.linkOwners.map((owner) => [
        owner.authorityId,
        hex(clientCompiledOwnerCompileUnitV1(owner)),
      ]),
    ).toEqual(
      omitted.output.linkOwners.map((owner) => [
        owner.authorityId,
        hex(clientCompiledOwnerCompileUnitV1(owner)),
      ]),
    );
    // The setting is part of each DOM job's key, so restored outputs never cross it.
    expect(
      on.output.linkOwners.map((owner) => hex(clientCompiledOwnerCompileUnitV1(owner))),
    ).not.toEqual(
      off.output.linkOwners.map((owner) => hex(clientCompiledOwnerCompileUnitV1(owner))),
    );
  }, 120_000);
});

// `execution.runtimeTracking` rides the compile job input,
// independently of `attachmentHooks`; the DOM emitter adds tracking tables only while it is on.
describe("runtime tracking setting", () => {
  it("is on by default, is part of each compile job key when off, and does not touch attachment hooks", async () => {
    const [omitted, on, off, offWithHooks] = await Promise.all([
      emit(SOURCES),
      emit(SOURCES, undefined, true),
      emit(SOURCES, undefined, false),
      emit(SOURCES, true, false),
    ]);
    const units = (run: typeof omitted) =>
      run.output.linkOwners.map((owner) => hex(clientCompiledOwnerCompileUnitV1(owner)));
    expect(omitted.input.runtimeTracking).toBeUndefined();
    expect(on.input.runtimeTracking).toBeUndefined();
    expect(off.input.runtimeTracking).toBe(false);
    expect(units(on)).toEqual(units(omitted));
    expect(on.output.cold.hash).toBe(omitted.output.cold.hash);
    // A restored output never crosses the setting: the off keys are not the on keys.
    expect(units(off)).not.toEqual(units(omitted));
    const keys = (run: typeof omitted) => [
      ...restoreClientCompileJobsV1(
        run.output.linkOwners.map((owner) => clientCompiledOwnerCompileUnitV1(owner)!),
      ).outputs.keys(),
    ];
    const onKeys = new Set(keys(omitted));
    expect(keys(off).length).toBeGreaterThan(0);
    expect(keys(off).filter((key) => onKeys.has(key))).toEqual([]);
    // Off emits no tracking, and tracking stays independent of attachment hooks.
    expect(decode(omitted.output.cold.bytes)).toContain("_$track");
    expect(decode(off.output.cold.bytes)).not.toContain("_$track");
    expect(offWithHooks.output.attachmentSupport).toBeDefined();
    expect(decode(offWithHooks.output.cold.bytes)).toContain("_$attach");
    expect(decode(offWithHooks.output.cold.bytes)).not.toContain("_$track");
  }, 120_000);
});

describe("attachment hook refusals the authored surface cannot reach", () => {
  it("refuse every anchor of an initializer-form module", async () => {
    const authored = `export function App() { return <main><b onClick={go}>x</b></main>; }\nfunction go() {}\n`;
    const derived = await deriveProject([{ path: "app/main.tsx", source: authored }]);
    const roster = deriveAuthenticatedAuthoredSiteRoster(derived, HEAD);
    const rows = roster.rows.filter((row) => row.kind === "element");
    // One prefix line; `export ` becomes seven spaces, so every authored column stays put.
    const source =
      `export default (client) => { const { ${CLIENT_METHODS.join(", ")} } = client;\n` +
      `${authored.replace("export function", "       function")}_$define("app/main.tsx#App", App);\n};\n`;
    const starts = new Map(
      rows.map((row) => {
        const prefix = authored.slice(0, row.span.start).split("\n");
        return [
          `${prefix.length + 1}:${prefix.at(-1)!.length + 1}`,
          {
            id: row.contentId,
            startLine: prefix.length + 1,
            startColumn: prefix.at(-1)!.length + 1,
          },
        ];
      }),
    );
    const tagged = transformDeclaration({
      def: "app/main.tsx#App" as SlotId,
      source,
      slotIds: new Set(["app/main.tsx#App" as SlotId]),
      nfIdOf: (line, column) => starts.get(`${line}:${column}`),
      authoredSites: rows.map((row) => ({
        ref: row.ref,
        contentId: row.contentId,
        head: row.head,
      })),
      attachmentHooks: true,
    });
    expect(
      tagged.attachment?.anchors.map((anchor) => [anchor.kind, anchor.refusal, anchor.marked]),
    ).toEqual([
      ["intrinsic", "initializer-module", false],
      ["intrinsic", "initializer-module", false],
    ]);
    expect(tagged.code).not.toContain("_$attach");
    expect(tagged.code).not.toContain("__karstAnchor");
  });

  const MARK = "__karstAnchor$t";
  const ref = (siteId: string) =>
    ({
      container: {
        kind: "declaration",
        declaration: { scope: "module", modulePath: "m.tsx", localName: "C" },
      },
      siteId,
    }) as unknown as AuthoredSiteRef;
  const anchor = (
    index: number,
    parent: AttachmentAnchorPlanV1["parent"],
    events: AttachmentAnchorPlanV1["events"] = [],
  ) =>
    ({
      ref: ref(`s${index}`),
      kind: "intrinsic",
      host: 0,
      refusal: null,
      parent,
      marked: true,
      events,
    }) as AttachmentAnchorPlanV1;
  const hooks = (code: string, anchors: readonly AttachmentAnchorPlanV1[]) => {
    let table: AttachmentSupportTableV1 | undefined;
    const out = transformSync(code, {
      babelrc: false,
      configFile: false,
      plugins: [
        () => ({
          visitor: {
            Program(path: NodePath<t.Program>) {
              table = emitAttachmentHooks(
                path,
                {
                  markProperty: MARK,
                  port: "_$attach",
                  hosts: ["_attach0$t"],
                  hostSites: [ref("s-host")],
                  hostBindings: [[]],
                  anchors,
                },
                "m.tsx#C" as SlotId,
              );
            },
          },
        }),
      ],
    })!.code!;
    return { out, table: table! };
  };
  const PRELUDE = `import { template as _$template, getNextElement as _$getNextElement, setProperty as _$setProperty, insert as _$insert } from "@solidjs/web";
var _tmpl$ = _$template(\`<div><p><b></b></p><em></em><span><a></a></span></div>\`);`;

  it("judge child properties, marker-less inserts, tuple and ambiguous handlers from compiled output", () => {
    // Shapes the pinned backend emits only for inputs the normalizer refuses today.
    const { out, table } = hooks(
      `${PRELUDE}
function C(remove, value) {
  const _attach0$t = _$attach("m.tsx#C", 0, () => ({}));
  var _el$ = _$getNextElement(_tmpl$), _el$2 = _el$.firstChild, _el$3 = _el$2.firstChild, _el$4 = _el$2.nextSibling,
    _el$5 = _el$4.nextSibling, _el$6 = _el$5.firstChild;
  _el$.${MARK} = 0;
  _el$2.${MARK} = 1;
  _el$3.${MARK} = 2;
  _$setProperty(_el$2, "textContent", value);
  _el$4.${MARK} = 3;
  _el$4._$$click = remove;
  _el$4._$$clickData = 3;
  _el$4.addEventListener("focus", remove);
  _el$4.addEventListener("focus", value);
  _el$5.${MARK} = 4;
  _el$6.${MARK} = 5;
  _$insert(_el$5, value);
  return _el$;
}`,
      [
        anchor(0, "value"),
        anchor(1, 0),
        anchor(2, 1),
        anchor(3, 0, [
          { attribute: "onClick", event: "click", form: "plain" },
          { attribute: "onFocus", event: "focus", form: "plain" },
          { attribute: "onBlur", event: "blur", form: "unsupported" },
        ]),
        anchor(4, 0),
        anchor(5, 4),
      ],
    );
    const position = (row: AttachmentSupportTableV1["anchors"][number]) =>
      [row.before, row.after].map((support) =>
        "placement" in support ? support.placement : support.refused,
      );
    expect(table.anchors.map(position)).toEqual([
      ["value-position", "value-position"],
      ["static-sibling", "static-sibling"],
      ["child-property", "child-property"],
      ["static-sibling", "static-sibling"],
      ["static-sibling", "parent-tail"],
      ["marker-less-insert", "marker-less-insert"],
    ]);
    expect(table.anchors[3]!.handlers).toEqual([
      { event: "onClick", refused: "tuple-handler" },
      { event: "onFocus", refused: "compiled-shape" },
      { event: "onBlur", refused: "unsupported-handler" },
    ]);
    expect(table.anchors.map((row) => row.element)).toEqual([null, 0, null, 1, 2, null]);
    expect(out).toContain("_el$4._$$click = remove;");
    expect(out).toContain("_attach0$t.e(0, _el$2);");
    expect(out).not.toContain(MARK);
    // Walks only the removed markers needed are pruned.
    expect(out).not.toContain("_el$6");
  });

  it("fail loudly when a correlation marker escapes its element statement", () => {
    expect(() =>
      hooks(
        `${PRELUDE}
function C() {
  var _el$ = _$getNextElement(_tmpl$), _el$2 = _el$.firstChild;
  _el$2.${MARK} = 1;
  console.log(_el$2.${MARK});
  return _el$;
}`,
        [anchor(0, "value"), anchor(1, 0)],
      ),
    ).toThrow(/marker escaped/);
    expect(() =>
      hooks(
        `${PRELUDE}
function C() {
  var _el$ = _$getNextElement(_tmpl$), _el$2 = _el$.firstChild;
  _el$2.${MARK} = 1;
  return \`\${_el$2}${MARK}\`;
}`,
        [anchor(0, "value"), anchor(1, 0)],
      ),
    ).toThrow(/marker escaped/);
  });
});
