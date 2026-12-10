import { describe, expect, test } from "vitest";
import { nodeAtPath, type NormNode } from "@karst/nf-core";

import { normalizeProjectModulesSync, type NormProject, type ProjectSource } from "../src/index";
import {
  applyNfOperationsV1,
  type NfNodeHandleV1,
  type NfOperationsOutcomeV1,
  type NfOperationV1,
  type NfTypeAnswerV1,
  type NfTypeRequestV1,
} from "../src/nf-operations/index";
import { expectOutcomeColdParity } from "./support/operation-parity";
import { EMPTY_CATALOG_RECORDS } from "./support/catalog-records";

const MAIN = "app/main.tsx";
const SIDE = "app/side.tsx";

const APP = `import { createSignal, For } from "solid-js";
import { helper } from "./util";

export type Row = { name: string };

function own(n: number): string {
  return String(n);
}

export default function App(props: { title: string; rows: Row[]; children?: unknown }) {
  const [count, setCount] = createSignal(0);
  const label = helper(count());
  const config = { size: 2 };
  return (
    <div>
      <section>
        <h1>{props.title}</h1>
        <p>{label} {count()}</p>
        <button onClick={() => {
          // Count one more.
          setCount(count() + 1);
        }}>{own(config.size)}</button>
      </section>
      <em>static</em>
      <ul>
        <For each={props.rows}>{(row) => (
          <li>
            <b>{row.name}</b>
          </li>
        )}</For>
      </ul>
    </div>
  );
}
`;
const UTIL = {
  path: "app/util.ts",
  source: "export function helper(n: number): string {\n  return String(n);\n}\n",
};
const SIDE_SOURCE =
  "export function Side() {\n  return (\n    <aside>\n      <hr />\n    </aside>\n  );\n}\n";

interface Fixture {
  readonly sources: ProjectSource;
  readonly project: NormProject;
}

function fixture(main = APP, side = SIDE_SOURCE): Fixture {
  const sources = [{ path: MAIN, source: main }, UTIL, { path: SIDE, source: side }];
  return {
    sources,
    project: normalizeProjectModulesSync(sources, {
      catalogRecords: EMPTY_CATALOG_RECORDS,
      admitsVehicleSpecifier: () => true,
    }),
  };
}

const STRING: NfTypeAnswerV1 = { kind: "type", text: "string", imports: [] };
const ANSWERS: Readonly<Record<string, NfTypeAnswerV1>> = {
  title: STRING,
  label: STRING,
  count: {
    kind: "type",
    text: "Accessor<number>",
    imports: [{ name: "Accessor", from: { package: "solid-js" } }],
  },
  setCount: {
    kind: "type",
    text: "Setter<number>",
    imports: [{ name: "Setter", from: { package: "solid-js" } }],
  },
  config: { kind: "type", text: "{ size: number; }", imports: [] },
  row: { kind: "type", text: "Row", imports: [{ name: "Row", from: { project: MAIN } }] },
};

/**
 * A type lookup answering by the name the first use reads (an identifier's name, a prop read's
 * root), recording each request with the kinds of its binder and uses.
 */
function lookup(at: Fixture, answers: Readonly<Record<string, NfTypeAnswerV1>> = ANSWERS) {
  const requests: {
    readonly name: string;
    readonly binding: string;
    readonly uses: readonly string[];
  }[] = [];
  const typeOf = (request: NfTypeRequestV1): NfTypeAnswerV1 => {
    const file = at.project.files.find((entry) => entry.path === request.path)!;
    const node = (path: readonly number[]) => nodeAtPath(file.nf, path)!;
    const name = node(request.uses[0]!).atoms[0]!;
    requests.push({
      name,
      binding: node(request.binding).kind,
      uses: request.uses.map((use) => node(use).kind),
    });
    const answer = answers[name];
    if (answer === undefined) throw new Error(`no type for ${name}`);
    return answer;
  };
  return { typeOf, requests };
}

const noLookup = (): NfTypeAnswerV1 => {
  throw new Error("the lookup is not asked");
};

/** Runs `operation` alone; `typeOf` null runs it without a type lookup. */
function run(
  at: Fixture,
  operation: NfOperationV1,
  typeOf: ((request: NfTypeRequestV1) => NfTypeAnswerV1) | null = lookup(at).typeOf,
): NfOperationsOutcomeV1 {
  return applyNfOperationsV1({
    catalogRecords: EMPTY_CATALOG_RECORDS,
    files: at.project.files,
    operations: [operation],
    ...(typeOf === null ? {} : { typeOf }),
  });
}

type Applied = Extract<NfOperationsOutcomeV1, { kind: "applied" }>;

function applied(outcome: NfOperationsOutcomeV1): Applied {
  if (outcome.kind !== "applied") throw new Error(`refused: ${JSON.stringify(outcome.diagnostic)}`);
  return outcome;
}

function refused(
  outcome: NfOperationsOutcomeV1,
): Extract<NfOperationsOutcomeV1, { kind: "refused" }> {
  if (outcome.kind !== "refused") throw new Error("expected a refusal");
  return outcome;
}

const textOf = (outcome: Applied, path: string): string =>
  outcome.changed.find((entry) => entry.path === path)!.text;

/** The one node of `path` that `pick` selects, with its occurrence. */
function find(at: Fixture, path: string, pick: (node: NormNode) => boolean): NfNodeHandleV1 {
  const file = at.project.files.find((entry) => entry.path === path)!;
  const found: { node: NormNode; occurrence: number[] }[] = [];
  const visit = (node: NormNode, occurrence: number[]): void => {
    if (pick(node)) found.push({ node, occurrence });
    node.children.forEach((child, index) => visit(child, [...occurrence, index]));
  };
  visit(file.nf, []);
  if (found.length !== 1) throw new Error(`expected one node, found ${found.length}`);
  return { kind: "node", path, id: found[0]!.node.id, occurrence: found[0]!.occurrence };
}

const element = (tag: string) => (node: NormNode) =>
  node.kind === "Element" && node.atoms[0] === tag;

const toNew = (path = "app/header.tsx") => ({ kind: "new-module", path }) as const;
const into = (
  path: string,
  placement: Extract<NfOperationV1, { kind: "component.extract" }>["destination"] extends infer D
    ? D extends { kind: "existing-module"; placement: infer P }
      ? P
      : never
    : never = { kind: "start" },
) => ({ kind: "existing-module", module: { kind: "module", path }, placement }) as const;

const extract = (
  target: NfNodeHandleV1,
  destination: Extract<NfOperationV1, { kind: "component.extract" }>["destination"],
  name = "Header",
  types?: Readonly<Record<string, string>>,
): NfOperationV1 => ({
  kind: "component.extract",
  target,
  name,
  destination,
  ...(types === undefined ? {} : { types }),
});

const reason = (code: string, name: string, params: Readonly<Record<string, string>> = {}) => ({
  diagnostic: { code, repair: { params: { reason: name, ...params } } },
});

const expectRoundTrip = (outcome: Applied, at: Fixture): void =>
  expectOutcomeColdParity(outcome, at.sources, {
    catalogRecords: EMPTY_CATALOG_RECORDS,
    ...{ admitsVehicleSpecifier: () => true },
  });

/** The app's text with `declaration` added to its body and `element` in place of `<em>`. */
const appWith = (declaration: string, element: string): string =>
  APP.replace(
    "  const config = { size: 2 };\n",
    `  const config = { size: 2 };\n  ${declaration}\n`,
  ).replace("      <em>static</em>\n", `      ${element}\n`);
const local = (declaration: string, element: string) => fixture(appWith(declaration, element));
const target = (at: Fixture, tag: string) => find(at, MAIN, element(tag));

describe("component.extract", () => {
  test("captures become props: a prop read, locals and a member chain of a local; the element's module reads travel as jsx.move's do", () => {
    const at = fixture();
    const { typeOf, requests } = lookup(at);
    const section = find(at, MAIN, element("section"));
    const outcome = applied(run(at, extract(section, toNew()), typeOf));
    const header = textOf(outcome, "app/header.tsx");
    expect(header).toContain('import type { Accessor, Setter } from "solid-js";\n');
    expect(header).toContain(
      "export function Header(props: { title: string; label: string; count: Accessor<number>; " +
        "setCount: Setter<number>; config: { size: number } }) {\n",
    );
    for (const read of [
      "{props.title}",
      "{props.label} {props.count()}",
      "props.setCount(props.count() + 1);",
      "{own(props.config.size)}",
      "// Count one more.",
    ])
      expect(header).toContain(read);
    // `own`, which only the element reads, moves along.
    expect(header).toMatch(/^function own\(n: number\): string \{$/mu);
    const main = textOf(outcome, MAIN);
    expect(main).toContain('import { Header } from "./header";\n');
    expect(main).toContain(
      "      <Header title={props.title} label={label} count={count} setCount={setCount} config={config} />\n",
    );
    for (const gone of ["<section>", "function own", "Count one more"])
      expect(main).not.toContain(gone);
    // The lookup reads each capture at its binder and its reads in the element.
    expect(requests).toEqual([
      { name: "title", binding: "ComponentPropsParam", uses: ["PropRead"] },
      { name: "label", binding: "Ident", uses: ["Ident"] },
      { name: "count", binding: "Ident", uses: ["Ident", "Ident"] },
      { name: "setCount", binding: "Ident", uses: ["Ident"] },
      { name: "config", binding: "Ident", uses: ["Ident"] },
    ]);
    expect(outcome.operations[0]).toMatchObject({
      status: "created",
      declarations: [{ name: "own", change: "moved", from: MAIN, to: "app/header.tsx" }],
      sites: [{ path: MAIN, occurrence: section.occurrence, change: { kind: "subtree" } }],
    });
    expect(outcome.operations[0]!.refs?.map((ref) => ref.path)).toEqual(["app/header.tsx", MAIN]);
    expectRoundTrip(outcome, at);
  });

  test("a <For> item becomes a prop; a types entry is used as written and skips the lookup", () => {
    const at = fixture();
    const after = {
      kind: "after",
      target: { kind: "component", path: MAIN, name: "App" },
    } as const;
    const outcome = applied(
      run(
        at,
        extract(find(at, MAIN, element("b")), into(MAIN, after), "Name", { row: "Row" }),
        noLookup,
      ),
    );
    const main = textOf(outcome, MAIN);
    expect(main).toContain("            <Name row={row} />\n");
    expect(main).toContain("function Name(props: { row: Row }) {\n");
    expect(main).toContain("{props.row.name}");
    expect(main).not.toContain("export function Name");
    expect(main.indexOf("function Name")).toBeGreaterThan(
      main.indexOf("export default function App"),
    );
    expect(outcome.operations[0]!.sites).toEqual([
      {
        path: MAIN,
        occurrence: find(at, MAIN, element("b")).occurrence,
        change: { kind: "subtree" },
      },
      { path: MAIN, occurrence: [4], change: { kind: "position" } },
    ]);
    expectRoundTrip(outcome, at);
  });

  test("into an existing module: the type imports go there, the use imports the component", () => {
    const at = fixture();
    const { typeOf, requests } = lookup(at);
    const before = {
      kind: "before",
      target: find(at, SIDE, (node) => node.kind === "ComponentDecl"),
    } as const;
    const outcome = applied(
      run(at, extract(find(at, MAIN, element("b")), into(SIDE, before), "Name"), typeOf),
    );
    expect(requests).toEqual([{ name: "row", binding: "Param", uses: ["PropRead"] }]);
    const side = textOf(outcome, SIDE);
    expect(side).toMatch(/^import type \{ Row \} from "\.\/main";\n/u);
    expect(side.indexOf("export function Name(props: { row: Row }) {")).toBeLessThan(
      side.indexOf("export function Side()"),
    );
    expect(textOf(outcome, MAIN)).toContain('import { Name } from "./side";\n');
    expectRoundTrip(outcome, at);
  });

  test("an element without captures becomes a component without props", () => {
    const at = fixture();
    const outcome = applied(
      run(at, extract(find(at, MAIN, element("em")), toNew("app/note.tsx"), "Note"), noLookup),
    );
    expect(textOf(outcome, "app/note.tsx")).toContain("export function Note() {\n");
    expect(textOf(outcome, MAIN)).toContain("      <Note />\n");
    expectRoundTrip(outcome, at);
  });

  test("a destination's import of a type's declaration is reused; another binding of its name refuses", () => {
    const at = fixture(
      APP,
      `import type { Accessor as Getter } from "solid-js";\n\n${SIDE_SOURCE}export type Shown = Getter<string>;\n`,
    );
    const p = (node: NormNode) => node.kind === "Element" && node.atoms[0] === "p";
    const outcome = applied(run(at, extract(find(at, MAIN, p), into(SIDE)), lookup(at).typeOf));
    const side = textOf(outcome, SIDE);
    expect(side).toContain(
      "export function Header(props: { label: string; count: Getter<number> }) {",
    );
    expect(side).not.toContain("import type { Accessor }");
    expectRoundTrip(outcome, at);
    const bound = fixture(APP, `${SIDE_SOURCE}\nexport const Accessor = 1;\n`);
    expect(
      refused(run(bound, extract(find(bound, MAIN, p), into(SIDE)), lookup(bound).typeOf)),
    ).toMatchObject(reason("KST_EDIT_OPERATION_REFUSED", "name-collision"));
  });

  describe("prop types", () => {
    test.each(["any", "mixed", "unexported", "unmapped"] as const)(
      "an untyped %s answer refuses prop-type and names the prop",
      (untyped) => {
        const at = fixture();
        const answers = { ...ANSWERS, count: { kind: "untyped", reason: untyped } as const };
        expect(
          refused(
            run(
              at,
              extract(find(at, MAIN, element("section")), toNew()),
              lookup(at, answers).typeOf,
            ),
          ),
        ).toMatchObject(
          reason("KST_EDIT_OPERATION_REFUSED", "prop-type", { prop: "count", untyped }),
        );
      },
    );

    test("without a lookup each prop the types do not name refuses prop-type", () => {
      const at = fixture();
      const section = find(at, MAIN, element("section"));
      expect(refused(run(at, extract(section, toNew()), null))).toMatchObject(
        reason("KST_EDIT_OPERATION_REFUSED", "prop-type", {
          prop: "title",
          untyped: "unavailable",
        }),
      );
      const types = {
        title: "string",
        label: "string",
        count: "() => number",
        setCount: "(n: number) => void",
        config: "{ size: number }",
      };
      expectRoundTrip(applied(run(at, extract(section, toNew(), "Header", types), null)), at);
    });

    test("a types entry that names no prop, or is not one type, refuses request-shape", () => {
      const at = fixture();
      const b = find(at, MAIN, element("b"));
      const cases: readonly Readonly<Record<string, string>>[] = [
        { row: "Row", other: "string" },
        { row: "Row; type X = 1" },
        { row: "Row // note" },
        { row: " " },
      ];
      for (const types of cases) {
        expect(
          refused(run(at, extract(b, toNew(), "Header", types), noLookup)),
          JSON.stringify(types),
        ).toMatchObject({
          diagnostic: {
            code: "KST_SOURCE_REQUEST_INVALID",
            repair: { params: { reason: "request-shape" } },
          },
        });
      }
    });
  });

  describe("refusals", () => {
    test("a local and a prop read of one name refuse name-collision", () => {
      const at = local('const title = "a";', "<i title={title}>{props.title}</i>");
      expect(refused(run(at, extract(target(at, "i"), toNew())))).toMatchObject(
        reason("KST_EDIT_OPERATION_REFUSED", "name-collision"),
      );
    });

    test("a capture named ref or children refuses capture", () => {
      for (const at of [
        local("const ref = 1;", "<i>{ref}</i>"),
        local("", "<i>{String(props.children)}</i>"),
      ]) {
        expect(refused(run(at, extract(target(at, "i"), toNew())))).toMatchObject(
          reason("KST_EDIT_OPERATION_REFUSED", "capture"),
        );
      }
    });

    test("reading the props object whole, a captured JSX tag, an assigned capture and this refuse capture", () => {
      const cases = [
        local("", "<i {...props} />"),
        local("const Item = helper;", "<i><Item /></i>"),
        local("let hits = 0;", "<i onClick={() => hits++}>{hits}</i>"),
        local("let el: HTMLElement | undefined;", "<i ref={el} />"),
      ];
      for (const at of cases)
        expect(refused(run(at, extract(target(at, "i"), toNew())))).toMatchObject(
          reason("KST_EDIT_OPERATION_REFUSED", "capture"),
        );
      const method = fixture(
        APP.replace(
          "function own",
          "const o = {\n  f(a: number) {\n    return <i onClick={() => console.log(this)}>{a}</i>;\n" +
            "  },\n};\n\nfunction own",
        ).replace("<em>static</em>", "<em>{o.f(1)}</em>"),
      );
      expect(
        refused(
          run(
            method,
            extract(target(method, "i"), toNew()),
            lookup(method, { a: { kind: "type", text: "number", imports: [] } }).typeOf,
          ),
        ),
      ).toMatchObject(reason("KST_EDIT_OPERATION_REFUSED", "capture"));
    });

    test("a capture whose type is local to the owner refuses prop-type unexported", () => {
      const at = fixture();
      const answers = { ...ANSWERS, row: { kind: "untyped", reason: "unexported" } as const };
      expect(
        refused(
          run(at, extract(find(at, MAIN, element("b")), toNew()), lookup(at, answers).typeOf),
        ),
      ).toMatchObject(
        reason("KST_EDIT_OPERATION_REFUSED", "prop-type", { prop: "row", untyped: "unexported" }),
      );
    });

    test("the element binding props where a capture is read refuses name-collision", () => {
      const at = local(
        "",
        "<i onClick={(props: MouseEvent) => setCount(count() + props.detail)}>x</i>",
      );
      expect(refused(run(at, extract(target(at, "i"), toNew())))).toMatchObject(
        reason("KST_EDIT_OPERATION_REFUSED", "name-collision"),
      );
    });

    test("a name bound around the element or in the destination refuses name-collision", () => {
      const around = local("const Header = 1;", "<i>{String(Header)}</i>");
      expect(refused(run(around, extract(target(around, "i"), toNew())))).toMatchObject(
        reason("KST_EDIT_OPERATION_REFUSED", "name-collision"),
      );
      const at = fixture();
      expect(
        refused(run(at, extract(find(at, MAIN, element("em")), into(SIDE), "Side"))),
      ).toMatchObject(reason("KST_EDIT_OPERATION_REFUSED", "name-collision"));
      expect(
        refused(run(at, extract(find(at, MAIN, element("em")), into(MAIN), "App"))),
      ).toMatchObject(reason("KST_EDIT_OPERATION_REFUSED", "name-collision"));
    });

    test("an element no function holds refuses target", () => {
      const at = fixture(`${APP}\nexport const banner = <aside>{1}</aside>;\n`);
      expect(refused(run(at, extract(find(at, MAIN, element("aside")), toNew())))).toMatchObject(
        reason("KST_SOURCE_OPERATION_INAPPLICABLE", "target"),
      );
    });

    test("a component that changes the client entry selection refuses reserved-export", () => {
      // The entry module's one component, unexported, is the client entry; a second one in that module is ambiguous.
      const at = fixture(
        "function App() {\n  return (\n    <div>\n      <p>x</p>\n    </div>\n  );\n}\n",
      );
      const p = find(at, MAIN, element("p"));
      expect(refused(run(at, extract(p, into(MAIN))))).toMatchObject(
        reason("KST_EDIT_OPERATION_REFUSED", "reserved-export"),
      );
      expectRoundTrip(applied(run(at, extract(p, toNew()))), at);
    });

    test("a name that is not a component name and a destination that is not a .tsx module refuse KST_SOURCE_REQUEST_INVALID", () => {
      const at = fixture();
      const em = find(at, MAIN, element("em"));
      // An HTTP method name is not a component name, so it never becomes a route module's handler export.
      for (const name of ["header", "GET"]) {
        expect(refused(run(at, extract(em, toNew(), name)))).toMatchObject({
          diagnostic: {
            code: "KST_SOURCE_REQUEST_INVALID",
            repair: { params: { reason: "request-shape", field: "name" } },
          },
        });
      }
      expect(refused(run(at, extract(em, toNew("app/header.ts"))))).toMatchObject({
        diagnostic: {
          code: "KST_SOURCE_REQUEST_INVALID",
          repair: { params: { reason: "invalid-path" } },
        },
      });
      expect(refused(run(at, extract(em, into(UTIL.path))))).toMatchObject({
        diagnostic: {
          code: "KST_SOURCE_REQUEST_INVALID",
          repair: { params: { reason: "request-shape" } },
        },
      });
    });

    test("an extract beside another operation refuses request-shape", () => {
      const at = fixture();
      const outcome = applyNfOperationsV1({
        catalogRecords: EMPTY_CATALOG_RECORDS,
        files: at.project.files,
        operations: [
          { kind: "module.create", path: "app/x.ts" },
          extract(find(at, MAIN, element("em")), toNew()),
        ],
      });
      expect(refused(outcome)).toMatchObject({
        index: 1,
        diagnostic: { code: "KST_SOURCE_REQUEST_INVALID" },
      });
    });
  });

  describe("bindings the owner keeps", () => {
    test("a binding its owner assigns refuses capture: a ref the element reads, an assignment in another function", () => {
      const focus = local(
        "let input: HTMLInputElement | undefined;",
        "<input ref={input} />\n      <u onClick={() => input?.focus()}>Focus</u>",
      );
      expect(refused(run(focus, extract(target(focus, "u"), toNew())))).toMatchObject(
        reason("KST_EDIT_OPERATION_REFUSED", "capture"),
      );
      expect(refused(run(focus, extract(target(focus, "u"), toNew())))).toMatchObject({
        diagnostic: { message: expect.stringContaining("input is assigned in its owner") },
      });
      const reset = local(
        "let hits = 0;\n  const reset = () => {\n    hits = 0;\n  };",
        "<i onClick={reset}>{hits}</i>",
      );
      expect(
        refused(
          run(
            reset,
            extract(target(reset, "i"), toNew()),
            lookup(reset, { reset: { kind: "type", text: "() => void", imports: [] } }).typeOf,
          ),
        ),
      ).toMatchObject({
        ...reason("KST_EDIT_OPERATION_REFUSED", "capture"),
        ...{ diagnostic: { message: expect.stringContaining("hits is assigned in its owner") } },
      });
      // A destructuring assignment assigns each leaf: an element's default target, a property's
      // target, a rest target.
      for (const write of ["[hits = 0] = [];", "({ a: hits } = { a: 0 });", "[...hits] = [];"]) {
        const pattern = local(
          `let hits = 0;\n  const reset = () => {\n    ${write}\n  };`,
          "<i onClick={reset}>{hits}</i>",
        );
        expect(
          refused(
            run(
              pattern,
              extract(target(pattern, "i"), toNew()),
              lookup(pattern, { reset: { kind: "type", text: "() => void", imports: [] } }).typeOf,
            ),
          ),
          write,
        ).toMatchObject({
          ...reason("KST_EDIT_OPERATION_REFUSED", "capture"),
          ...{ diagnostic: { message: expect.stringContaining("hits is assigned in its owner") } },
        });
      }
    });

    test("a capture declared after the element refuses capture; a function declaration is hoisted", () => {
      const app = (declaration: string) =>
        fixture(
          APP.replace(
            "  return (\n",
            `  const view = <i onClick={() => later()}>x</i>;\n  ${declaration}\n  return (\n`,
          ).replace("      <em>static</em>\n", "      {view}\n"),
        );
      const constant = app("const later = () => {};");
      expect(
        refused(
          run(
            constant,
            extract(target(constant, "i"), toNew(), "Header", { later: "() => void" }),
            null,
          ),
        ),
      ).toMatchObject(reason("KST_EDIT_OPERATION_REFUSED", "capture"));
      expect(
        refused(
          run(
            constant,
            extract(target(constant, "i"), toNew(), "Header", { later: "() => void" }),
            null,
          ),
        ),
      ).toMatchObject({
        diagnostic: { message: expect.stringContaining("later is declared after the element") },
      });
      const hoisted = app("function later() {}");
      const outcome = applied(
        run(
          hoisted,
          extract(target(hoisted, "i"), toNew(), "Header", { later: "() => void" }),
          null,
        ),
      );
      expect(textOf(outcome, MAIN)).toContain(
        "  const view = (\n    <Header later={later} />\n  );\n  function later() {}\n",
      );
      expectRoundTrip(outcome, hoisted);
    });
  });

  describe("directives", () => {
    const TIP = "export function tip(element: Element) {\n  element.remove();\n}\n";
    const directives = (element: string, declaration = "") =>
      appWith(declaration, element).replace(
        'import { helper } from "./util";\n',
        'import { helper } from "./util";\nimport { tip } from "./side";\n\n' +
          "function mark(element: Element) {\n  element.remove();\n}\n",
      );
    const at = (main: string): Fixture => fixture(main, TIP);

    test("an imported directive is imported at the destination and a module directive the element alone reads moves along", () => {
      const from = at(directives("<i use:tip use:mark>x</i>"));
      const outcome = applied(run(from, extract(target(from, "i"), toNew(), "Header"), noLookup));
      const header = textOf(outcome, "app/header.tsx");
      expect(header).toContain('import { tip } from "./side";\n');
      expect(header).toMatch(/^function mark\(element: Element\) \{$/mu);
      expect(header).toContain("<i use:tip use:mark>");
      expect(textOf(outcome, MAIN)).not.toContain("function mark");
      expectRoundTrip(outcome, from);
    });

    test("a directive of the owner refuses capture", () => {
      const from = at(
        directives("<i use:own>x</i>", "const own = (element: Element) => element.remove();"),
      );
      expect(refused(run(from, extract(target(from, "i"), toNew()), noLookup))).toMatchObject(
        reason("KST_EDIT_OPERATION_REFUSED", "capture"),
      );
      expect(refused(run(from, extract(target(from, "i"), toNew()), noLookup))).toMatchObject({
        diagnostic: { message: expect.stringContaining("directive own") },
      });
    });

    test("jsx.move carries an imported directive's import to the destination", () => {
      const moving = fixture(
        directives("<i use:tip>x</i>"),
        `${TIP}\nexport function Side() {\n  return (\n    <aside>\n      <hr />\n    </aside>\n  );\n}\n`,
      );
      const outcome = applied(
        applyNfOperationsV1({
          catalogRecords: EMPTY_CATALOG_RECORDS,
          files: moving.project.files,
          operations: [
            {
              kind: "jsx.move",
              target: target(moving, "i"),
              parent: find(moving, SIDE, element("aside")),
              placement: { kind: "last" },
            },
          ],
        }),
      );
      expect(textOf(outcome, SIDE)).toContain("<i use:tip>");
      expectRoundTrip(outcome, moving);
    });
  });

  describe("directives bound by a template item or a destructured prop", () => {
    const FNS =
      'import { For } from "solid-js";\n\nexport function App(props: { fns: ((element: Element) => void)[] }) {\n' +
      "  return (\n    <ul>\n      <For each={props.fns}>{(fn) => (\n        <b>\n          <s>y</s>\n          <i use:fn>x</i>\n" +
      "        </b>\n      )}</For>\n    </ul>\n  );\n}\n";
    const TIP =
      "export function App({ tip }: { tip: (element: Element) => void }) {\n  return (\n    <div>\n      <s>y</s>\n" +
      "      <i use:tip>x</i>\n    </div>\n  );\n}\n";
    const move = (from: Fixture, parent: NfNodeHandleV1) =>
      applyNfOperationsV1({
        catalogRecords: EMPTY_CATALOG_RECORDS,
        files: from.project.files,
        operations: [
          { kind: "jsx.move", target: target(from, "i"), parent, placement: { kind: "last" } },
        ],
      });

    test("jsx.move keeps a <For> item's or a destructured prop's directive within its binding", () => {
      for (const main of [FNS, TIP]) {
        const from = fixture(main);
        const outcome = applied(move(from, target(from, "s")));
        expect(textOf(outcome, MAIN)).toMatch(/<s>\s*y\s*<i use:(fn|tip)>/u);
        expectRoundTrip(outcome, from);
      }
    });

    test("jsx.move of a destructured prop's directive to another component refuses capture", () => {
      const from = fixture(TIP);
      expect(refused(move(from, find(from, SIDE, element("aside"))))).toMatchObject(
        reason("KST_EDIT_OPERATION_REFUSED", "capture"),
      );
    });

    test("component.extract of an element holding the <For> that binds the directive", () => {
      const from = fixture(FNS);
      const outcome = applied(
        run(
          from,
          extract(target(from, "ul"), toNew(), "List", { fns: "((element: Element) => void)[]" }),
          null,
        ),
      );
      expect(textOf(outcome, "app/header.tsx")).toContain("<For each={props.fns}>");
      expect(textOf(outcome, "app/header.tsx")).toContain("<i use:fn>");
      expect(textOf(outcome, MAIN)).toContain("<List fns={props.fns} />");
      expectRoundTrip(outcome, from);
    });

    test("component.extract of a destructured prop's directive refuses capture", () => {
      const from = fixture(TIP);
      expect(refused(run(from, extract(target(from, "i"), toNew()), noLookup))).toMatchObject(
        reason("KST_EDIT_OPERATION_REFUSED", "capture"),
      );
    });
  });

  test("a ref to a const function elsewhere is no assignment; a ref in the element refuses capture", () => {
    const from = local(
      "const setEl = (element: HTMLElement) => element.focus();",
      "<input ref={setEl} />\n      <u onClick={() => setEl(document.body)}>x</u>",
    );
    const outcome = applied(
      run(
        from,
        extract(target(from, "u"), toNew(), "Header", { setEl: "(element: HTMLElement) => void" }),
        null,
      ),
    );
    expect(textOf(outcome, MAIN)).toContain("<Header setEl={setEl} />");
    expect(textOf(outcome, "app/header.tsx")).toContain("props.setEl(document.body)");
    expectRoundTrip(outcome, from);
    const inside = local(
      "const setEl = (element: HTMLElement) => element.focus();",
      "<u ref={setEl}>x</u>",
    );
    expect(
      refused(
        run(
          inside,
          extract(target(inside, "u"), toNew(), "Header", {
            setEl: "(element: HTMLElement) => void",
          }),
          null,
        ),
      ),
    ).toMatchObject({
      ...reason("KST_EDIT_OPERATION_REFUSED", "capture"),
      diagnostic: { message: expect.stringContaining("a ref cannot be a prop read") },
    });
  });

  describe("capture forms", () => {
    test("a <For> index accessor is passed as the template reads it", () => {
      const from = fixture(
        APP.replace("(row) => (", "(row, index) => (").replace(
          "<b>{row.name}</b>",
          "<b>{row.name}</b>\n            <s>{index()}</s>",
        ),
      );
      const outcome = applied(
        run(
          from,
          extract(target(from, "s"), into(MAIN), "Position", { index: "() => number" }),
          null,
        ),
      );
      const main = textOf(outcome, MAIN);
      expect(main).toContain("<Position index={index} />");
      expect(main).toContain("{props.index()}");
      expectRoundTrip(outcome, from);
    });

    test("a destructured prop is passed by its prop name and read through props", () => {
      const from = fixture(
        "export function App({ user: person }: { user: { name: string } }) {\n  return (\n    <div>\n      <p>{person.name}</p>\n" +
          "    </div>\n  );\n}\n",
      );
      const { typeOf, requests } = lookup(from, {
        user: { kind: "type", text: "{ name: string; }", imports: [] },
      });
      const outcome = applied(run(from, extract(target(from, "p"), toNew()), typeOf));
      expect(requests).toEqual([{ name: "user", binding: "ComponentParams", uses: ["PropRead"] }]);
      expect(textOf(outcome, MAIN)).toContain("<Header user={person} />");
      expect(textOf(outcome, "app/header.tsx")).toContain("{props.user.name}");
      expectRoundTrip(outcome, from);
    });

    test("a type lookup request names the destination", () => {
      const from = fixture();
      const destinations: (string | undefined)[] = [];
      const typeOf = (request: NfTypeRequestV1): NfTypeAnswerV1 => {
        destinations.push(request.destination);
        return { kind: "type", text: "Row", imports: [{ name: "Row", from: { project: MAIN } }] };
      };
      const outcome = applied(run(from, extract(target(from, "b"), into(MAIN), "Name"), typeOf));
      expect(destinations).toEqual([MAIN]);
      expect(textOf(outcome, MAIN)).toContain("function Name(props: { row: Row }) {");
      expectRoundTrip(outcome, from);
    });

    test("a typeof of an owner local in a type refuses capture", () => {
      const from = local(
        "",
        "<u onClick={() => {\n        const shown: typeof label = label;\n        console.log(shown);\n      }}>x</u>",
      );
      expect(refused(run(from, extract(target(from, "u"), toNew())))).toMatchObject(
        reason("KST_EDIT_OPERATION_REFUSED", "capture"),
      );
      expect(refused(run(from, extract(target(from, "u"), toNew())))).toMatchObject({
        diagnostic: { message: expect.stringContaining("names label of its owner in a type") },
      });
    });

    test("a type the owner's body declares refuses capture; jsx.move keeps it only under that body", () => {
      const from = local(
        "type Size = number;",
        "<u onClick={() => {\n        const shown = 1 as Size;\n        console.log(shown);\n      }}>x</u>",
      );
      expect(refused(run(from, extract(target(from, "u"), toNew()), noLookup))).toMatchObject({
        diagnostic: {
          code: "KST_EDIT_OPERATION_REFUSED",
          message: expect.stringContaining("names type Size, which its owner's body declares"),
        },
      });
      const move = (parent: NfNodeHandleV1) =>
        applyNfOperationsV1({
          catalogRecords: EMPTY_CATALOG_RECORDS,
          files: from.project.files,
          operations: [
            { kind: "jsx.move", target: target(from, "u"), parent, placement: { kind: "last" } },
          ],
        });
      expect(refused(move(find(from, SIDE, element("aside"))))).toMatchObject({
        diagnostic: {
          code: "KST_EDIT_OPERATION_REFUSED",
          message: expect.stringContaining("names type Size"),
        },
      });
      const within = applied(move(target(from, "section")));
      expect(textOf(within, MAIN)).toContain("1 as Size");
      expectRoundTrip(within, from);
    });

    test("a server function in the element moves with it: it captures no client binding (KST_SERVER_FUNCTION_INVALID)", () => {
      const from = fixture(
        appWith(
          "",
          '<form action={action(async (data: FormData) => {\n        "use server";\n        console.log(data.get("x"));\n      })}>x</form>',
        ).replace(
          'import { helper } from "./util";\n',
          'import { helper } from "./util";\nimport { action } from "@solidjs/router";\n',
        ),
      );
      const outcome = applied(run(from, extract(target(from, "form"), toNew()), noLookup));
      expect(textOf(outcome, "app/header.tsx")).toContain(
        'import { action } from "@solidjs/router";',
      );
      expect(textOf(outcome, "app/header.tsx")).toContain('"use server";');
      expectRoundTrip(outcome, from);
    });

    test("a note in an empty block of the element moves with it", () => {
      const from = local("", "<u onClick={() => {\n        // nothing yet\n      }}>x</u>");
      const outcome = applied(run(from, extract(target(from, "u"), toNew()), noLookup));
      expect(textOf(outcome, "app/header.tsx")).toContain("// nothing yet");
      expect(textOf(outcome, MAIN)).not.toContain("// nothing yet");
      expectRoundTrip(outcome, from);
    });

    test("an extract whose import makes the destination import the source back refuses import-cycle", () => {
      const from = fixture(
        APP.replace("export type Row", 'export const greeting = "hi";\n\nexport type Row'),
        `import { greeting } from "./main";\n\nconst shout = greeting.toUpperCase();\n\nexport function Side() {\n  return <aside>{shout}</aside>;\n}\n`,
      );
      expect(refused(run(from, extract(target(from, "em"), into(SIDE)), noLookup))).toMatchObject(
        reason("KST_EDIT_OPERATION_REFUSED", "import-cycle"),
      );
    });
  });
});
