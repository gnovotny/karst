import { describe, expect, test } from "vitest";

import {
  admittedCallableOccurrencesForModule,
  buildDeclIndex,
  canonicalClosureOccurrenceKey,
  deriveRetainedCallableFacts,
  escapedNestedCallableOccurrences,
  type DeclNode,
  type NormKind,
} from "../src/index";

const PATH = "app/main.tsx";
const node = (
  kind: NormKind,
  atoms: readonly string[] = [],
  children: readonly DeclNode[] = [],
): DeclNode => ({ kind, atoms, children });
const ident = (name: string): DeclNode => node("Ident", [name]);
const block = (...children: readonly DeclNode[]): DeclNode => node("Block", [], children);
const arrow = (body: DeclNode): DeclNode =>
  node("Arrow", [], [node("ParamList"), node("Missing"), body, node("Missing")]);
const fn = (name: string, body: DeclNode, tier?: "server"): DeclNode =>
  node("FuncDecl", tier === undefined ? [name] : [name, tier], [
    node("ParamList"),
    node("Missing"),
    body,
    node("Missing"),
  ]);
const variable = (name: string, initializer: DeclNode): DeclNode =>
  node("VarDecl", ["const"], [ident(name), node("Missing"), initializer]);
const call = (name: string, ...args: readonly DeclNode[]): DeclNode =>
  node("Call", [], [ident(name), node("Missing"), ...args]);
const element = (tag: string, ...attributes: readonly DeclNode[]): DeclNode =>
  node("Element", [tag], [node("AttrList", [], attributes), node("Missing"), node("Missing")]);
const event = (name: string, value: DeclNode): DeclNode =>
  element("button", node("Attr", [name], [value]));
const component = (name: string, ...statements: readonly DeclNode[]): DeclNode =>
  node(
    "ComponentDecl",
    [name],
    [node("Missing"), node("Missing"), block(...statements), node("Missing")],
  );

function derive(...declarations: readonly DeclNode[]) {
  return deriveRetainedCallableFacts({
    files: [
      {
        path: PATH,
        module: node("Module", [], declarations),
        imports: [],
      },
    ],
  });
}

describe("canonical retained callable facts", () => {
  test.each(["window", "FormData"])(
    "rederives the open-client %s ambient without producer-only facts",
    (name) => {
      const app = component("App", node("Return", [], [event("onClick", arrow(ident(name)))]));
      expect(derive(app).status).toBe("admitted");

      const shadowed = derive(variable(name, node("NumLit", ["1"])), app);
      expect(shadowed.status).toBe("admitted");
      if (shadowed.status !== "admitted") return;
      expect(
        [...shadowed.retainedClosures.values()].flatMap((closure) => closure.dependencies),
      ).toContainEqual(
        expect.objectContaining({
          reference: expect.objectContaining({ name }),
          resolution: expect.objectContaining({
            status: "bound",
            target: { modulePath: PATH, localName: name },
          }),
        }),
      );
    },
  );

  test("browser window does not acquire projected server authority", () => {
    const server = fn("load", block(node("Return", [], [ident("window")])), "server");
    expect(
      deriveRetainedCallableFacts({
        files: [{ path: PATH, module: node("Module", [], [server]), imports: [] }],
        semanticRoots: {
          projected: [
            {
              owner: { modulePath: PATH, localName: "load" },
              occurrencePath: [],
              role: "callable",
            },
          ],
        },
      }),
    ).toMatchObject({
      status: "refused",
      refusal: { diagnostic: { code: "KST_INLINE_HANDLER_INVALID", name: "window" } },
    });
  });

  test("traces a named event value through its factory and exact returned Arrow", () => {
    const returned = arrow(call("producer"));
    const makeHandler = fn("makeHandler", block(node("Return", [], [returned])));
    const producer = fn("producer", block());
    const unused = fn("unusedFactory", block(node("Return", [], [arrow(call("unrelated"))])));
    const app = component(
      "App",
      variable("handler", call("makeHandler")),
      node("Return", [], [event("onClick", ident("handler"))]),
    );

    const result = derive(makeHandler, producer, unused, app);
    expect(result.status).toBe("admitted");
    if (result.status !== "admitted") return;

    const makeOccurrence = {
      owner: { modulePath: PATH, localName: "makeHandler" },
      occurrencePath: [],
      role: "callable" as const,
    };
    const returnedOccurrence = {
      owner: { modulePath: PATH, localName: "makeHandler" },
      occurrencePath: [2, 0, 0],
      role: "callable" as const,
    };
    expect([...result.admittedCallableOccurrences.keys()]).toEqual(
      expect.arrayContaining([
        canonicalClosureOccurrenceKey(makeOccurrence),
        canonicalClosureOccurrenceKey(returnedOccurrence),
      ]),
    );
    expect(
      [...result.admittedCallableOccurrences.values()].some(
        (fact) => fact.occurrence.owner.localName === "unusedFactory",
      ),
    ).toBe(false);
    expect(admittedCallableOccurrencesForModule(result, PATH).facts).toEqual(
      result.admittedCallableOccurrences,
    );
  });

  test("escaped-callable expansion excludes a merely declared unused sibling", () => {
    const used = arrow(ident("value"));
    const unused = variable("unused", arrow(ident("other")));
    const factory = fn("factory", block(unused, node("Return", [], [used])));

    expect(
      escapedNestedCallableOccurrences({ modulePath: PATH, localName: "factory" }, [], factory),
    ).toEqual([
      {
        owner: { modulePath: PATH, localName: "factory" },
        occurrencePath: [2, 1, 0],
        role: "callable",
      },
    ]);
  });

  test("follows a nested JSX component and scans an unreached helper's event callback", () => {
    const usedHandler = arrow(ident("undefined"));
    const unusedHandler = arrow(ident("undefined"));
    const watcher = fn("Watcher", block(node("Return", [], [event("onClick", usedHandler)])));
    const unused = fn("Unused", block(node("Return", [], [event("onClick", unusedHandler)])));
    const app = component("App", watcher, unused, node("Return", [], [element("Watcher")]));

    const result = derive(app);
    expect(result.status).toBe("admitted");
    if (result.status !== "admitted") return;
    const paths = [...result.admittedCallableOccurrences.values()].map(
      (fact) => fact.occurrence.occurrencePath,
    );
    expect(paths).toContainEqual([2, 0, 2, 0, 0, 0, 0, 0]);
    // Lifted-node admission visits every element under the component, so the
    // ledger must also hold handlers inside helpers that nothing renders.
    expect(paths).toContainEqual([2, 1, 2, 0, 0, 0, 0, 0]);
  });

  test("ordinary call arguments require an explicit semantic root", () => {
    const callback = arrow(ident("undefined"));
    const app = component(
      "App",
      variable("value", call("keep", callback)),
      node("Return", [], [element("div")]),
    );

    const result = derive(app);
    expect(result.status).toBe("admitted");
    if (result.status !== "admitted") return;
    expect(result.admittedCallableOccurrences.size).toBe(0);

    const owned = deriveRetainedCallableFacts({
      files: [{ path: PATH, module: node("Module", [], [app]), imports: [] }],
      semanticRoots: {
        retained: [
          {
            owner: { modulePath: PATH, localName: "App" },
            occurrencePath: [2, 0, 2, 2],
            role: "callable",
          },
        ],
      },
    });
    expect(owned.status).toBe("admitted");
    if (owned.status !== "admitted") return;
    expect(
      [...owned.admittedCallableOccurrences.values()].map((fact) => fact.occurrence.occurrencePath),
    ).toEqual([[2, 0, 2, 2]]);
  });

  test("equal-content factory returns and nested shadows retain distinct occurrences", () => {
    const firstFactory = fn("firstFactory", block(node("Return", [], [arrow(ident("undefined"))])));
    const outerFactory = fn("same", block(node("Return", [], [arrow(ident("undefined"))])));
    const innerFactory = fn("same", block(node("Return", [], [arrow(ident("undefined"))])));
    const app = component(
      "App",
      variable("first", call("firstFactory")),
      block(
        innerFactory,
        variable("second", call("same")),
        node(
          "Return",
          [],
          [
            node(
              "Fragment",
              [],
              [event("onClick", ident("first")), event("onFocus", ident("second"))],
            ),
          ],
        ),
      ),
    );

    const result = derive(firstFactory, outerFactory, app);
    expect(result.status).toBe("admitted");
    if (result.status !== "admitted") return;
    const facts = [...result.admittedCallableOccurrences.values()];
    const firstReturned = facts.find(
      (fact) =>
        fact.occurrence.owner.localName === "firstFactory" &&
        fact.occurrence.occurrencePath.length > 0,
    );
    const innerReturned = facts.find(
      (fact) =>
        fact.occurrence.owner.localName === "App" && fact.occurrence.occurrencePath.at(-1) === 0,
    );
    expect(firstReturned).toBeDefined();
    expect(innerReturned).toBeDefined();
    expect(canonicalClosureOccurrenceKey(firstReturned!.occurrence)).not.toBe(
      canonicalClosureOccurrenceKey(innerReturned!.occurrence),
    );
    expect(
      facts.some(
        (fact) =>
          fact.occurrence.owner.localName === "same" && fact.occurrence.occurrencePath.length > 0,
      ),
    ).toBe(false);
  });

  test("forged semantic provenance refuses the entire ledger", () => {
    const app = component("App", node("Return", [], [event("onClick", arrow(ident("undefined")))]));
    const result = deriveRetainedCallableFacts({
      files: [{ path: PATH, module: node("Module", [], [app]), imports: [] }],
      semanticRoots: {
        retained: [
          {
            owner: { modulePath: PATH, localName: "App" },
            occurrencePath: [99],
            role: "callable",
          },
        ],
      },
    });

    expect(result).toMatchObject({
      status: "refused",
      refusal: {
        diagnostic: {
          code: "KST_INLINE_HANDLER_ID_MISMATCH",
          reason: "provenance-mismatch",
        },
      },
    });
  });

  test("authenticates nested callables owned by a deferred project export", () => {
    const externalPath = "catalog/toast.tsx";
    const toast = {
      ...component(
        "ToastExample",
        node("Return", [], [event("onClick", arrow(ident("showToast")))]),
      ),
      exported: true as const,
    };
    const result = deriveRetainedCallableFacts({
      files: [{ path: PATH, module: node("Module"), imports: [] }],
      externalExports: [
        {
          modulePath: externalPath,
          exportedName: "ToastExample",
          localName: "ToastExample",
          declaration: toast,
          imports: [
            {
              local: "showToast",
              imported: "showToast",
              specifier: "karst/catalog",
            },
          ],
        },
      ],
    });

    expect(result.status).toBe("admitted");
    if (result.status !== "admitted") return;
    expect([...result.admittedCallableOccurrences.values()]).toEqual([
      expect.objectContaining({
        occurrence: {
          owner: { modulePath: externalPath, localName: "ToastExample" },
          occurrencePath: [2, 0, 0, 0, 0, 0],
          role: "callable",
        },
      }),
    ]);
  });

  test("resolves a deferred component callback through its private owner-module sibling", () => {
    const externalPath = "catalog/collection.tsx";
    const helper = fn("errorText", block(node("Return", [], [node("StrLit", ["error"])])));
    const collection = {
      ...component("Collection", node("Return", [], [event("onClick", arrow(call("errorText")))])),
      exported: true as const,
    };
    const base = {
      files: [{ path: PATH, module: node("Module"), imports: [] }],
      externalExports: [
        {
          modulePath: externalPath,
          exportedName: "Collection",
          localName: "Collection",
          declaration: collection,
          imports: [],
        },
      ],
    };
    expect(deriveRetainedCallableFacts(base)).toMatchObject({
      status: "refused",
      refusal: { diagnostic: { code: "KST_INLINE_HANDLER_INVALID", name: "errorText" } },
    });

    const result = deriveRetainedCallableFacts({
      ...base,
      supportFiles: [
        {
          path: externalPath,
          module: node("Module", [], [helper, collection]),
          imports: [],
        },
      ],
    });
    expect(result.status).toBe("admitted");
    if (result.status !== "admitted") return;
    expect(
      [...result.admittedCallableOccurrences.values()].map(
        (fact) => fact.occurrence.owner.localName,
      ),
    ).toContain("errorText");
  });

  test("a caller-built declaration index is used instead of a second build", () => {
    const externalPath = "catalog/collection.tsx";
    const helper = fn("errorText", block(node("Return", [], [node("StrLit", ["error"])])));
    const collection = {
      ...component("Collection", node("Return", [], [event("onClick", arrow(call("errorText")))])),
      exported: true as const,
    };
    const files = [{ path: PATH, module: node("Module"), imports: [] }];
    const supportFiles = [
      {
        path: externalPath,
        module: node("Module", [], [helper, collection]),
        imports: [],
      },
    ];
    const input = {
      files,
      externalExports: [
        {
          modulePath: externalPath,
          exportedName: "Collection",
          localName: "Collection",
          declaration: collection,
          imports: [],
        },
      ],
      supportFiles,
    };
    const built = deriveRetainedCallableFacts(input);
    expect(built.status).toBe("admitted");
    expect(
      deriveRetainedCallableFacts({ ...input, index: buildDeclIndex([...files, ...supportFiles]) }),
    ).toEqual(built);
    // The passed index is authoritative: one without the support module loses the sibling.
    expect(
      deriveRetainedCallableFacts({
        ...input,
        index: buildDeclIndex(files, input.externalExports),
      }),
    ).toMatchObject({
      status: "refused",
      refusal: { diagnostic: { code: "KST_INLINE_HANDLER_INVALID", name: "errorText" } },
    });
  });

  describe("a callable reached through a member of a visible object literal", () => {
    const member = (object: DeclNode, name: string): DeclNode => node("Member", [name], [object]);
    const object = (...properties: readonly DeclNode[]): DeclNode =>
      node("ObjectLit", [], properties);
    const prop = (key: string, value: DeclNode): DeclNode => node("Prop", [key], [value]);
    const memberCall = (callee: DeclNode): DeclNode => node("Call", [], [callee, node("Missing")]);
    const save = fn("save", block());
    const saveKey = canonicalClosureOccurrenceKey({
      owner: { modulePath: PATH, localName: "save" },
      occurrencePath: [],
      role: "callable",
    });
    // `const api = …` is the first statement of App's block: [body, statement, init].
    const apiInit = [2, 0, 2];
    const inApp = (...path: readonly number[]) =>
      canonicalClosureOccurrenceKey({
        owner: { modulePath: PATH, localName: "App" },
        occurrencePath: [...apiInit, ...path],
        role: "callable",
      });
    const rows = (
      api: DeclNode,
      handler: DeclNode,
      ...moduleScope: readonly DeclNode[]
    ): readonly string[] => {
      const result = derive(
        save,
        ...moduleScope,
        component("App", api, node("Return", [], [event("onClick", handler)])),
      );
      if (result.status !== "admitted") throw new Error(JSON.stringify(result.refusal));
      return [...result.admittedCallableOccurrences.keys()];
    };

    test.each([
      ["a member handler", member(ident("api"), "press")],
      ["an arrow calling the member", arrow(memberCall(member(ident("api"), "press")))],
    ])("%s records the property's arrow and what it calls", (_name, handler) => {
      const api = variable(
        "api",
        object(prop("other", node("NumLit", ["1"])), prop("press", arrow(call("save")))),
      );
      expect(rows(api, handler)).toEqual(expect.arrayContaining([inApp(1, 0), saveKey]));
    });

    test("a shorthand or keyed function reference, a method and a nested literal are followed", () => {
      expect(
        rows(variable("api", object(prop("save", ident("save")))), member(ident("api"), "save")),
      ).toContain(saveKey);
      const method = node(
        "MethodProp",
        ["press"],
        [
          node(
            "FunctionExpr",
            [],
            [
              node("ParamList"),
              node("Missing"),
              block(node("ExprStmt", [], [call("save")])),
              node("Missing"),
            ],
          ),
        ],
      );
      expect(rows(variable("api", object(method)), member(ident("api"), "press"))).toEqual(
        expect.arrayContaining([inApp(0, 0), saveKey]),
      );
      const nested = variable(
        "api",
        object(prop("actions", object(prop("press", arrow(call("save")))))),
      );
      expect(rows(nested, member(member(ident("api"), "actions"), "press"))).toEqual(
        expect.arrayContaining([inApp(0, 0, 0, 0), saveKey]),
      );
    });

    test("a module-scope literal is followed under its own declaration", () => {
      const api = variable("api", object(prop("press", arrow(call("save")))));
      const result = derive(
        save,
        api,
        component("App", node("Return", [], [event("onClick", member(ident("api"), "press"))])),
      );
      expect(result.status).toBe("admitted");
      if (result.status !== "admitted") return;
      expect([...result.admittedCallableOccurrences.keys()]).toEqual(
        expect.arrayContaining([
          canonicalClosureOccurrenceKey({
            owner: { modulePath: PATH, localName: "api" },
            occurrencePath: [2, 0, 0],
            role: "callable",
          }),
          saveKey,
        ]),
      );
    });

    test("a member is call evidence: what the analysis cannot place is left out, never refused", () => {
      const go = variable("go", arrow(call("mystery")));
      const api = variable(
        "api",
        object(prop("go", ident("go")), prop("inline", arrow(call("mystery")))),
      );
      const app = (...handlers: readonly DeclNode[]) =>
        component(
          "App",
          go,
          api,
          node(
            "Return",
            [],
            [element("div"), ...handlers.map((handler) => event("onClick", handler))],
          ),
        );
      const appRow = (...path: readonly number[]) =>
        canonicalClosureOccurrenceKey({
          owner: { modulePath: PATH, localName: "App" },
          occurrencePath: path,
          role: "callable",
        });
      // Reached only through the object, an unbound name is left to its own gate and the rows stay.
      const evidence = derive(app(member(ident("api"), "go"), member(ident("api"), "inline")));
      expect(evidence.status).toBe("admitted");
      if (evidence.status !== "admitted") return;
      expect([...evidence.admittedCallableOccurrences.keys()].sort()).toEqual(
        [appRow(2, 0, 2), appRow(2, 1, 2, 1, 0)].sort(),
      );
      // The same arrow named by a bare handler is required, and refuses as it always did.
      expect(derive(app(member(ident("api"), "go"), ident("go")))).toMatchObject({
        status: "refused",
        refusal: { diagnostic: { code: "KST_INLINE_HANDLER_INVALID", name: "mystery" } },
      });
      expect(derive(app(ident("go"), member(ident("api"), "go")))).toMatchObject({
        status: "refused",
        refusal: { diagnostic: { code: "KST_INLINE_HANDLER_INVALID", name: "mystery" } },
      });
    });

    test("a container scan replayed across derivations keeps each derivation's evidence mode", () => {
      // The helper's JSX is reached only by scanning `go`, so its scan replays from the memo below.
      const go = variable(
        "go",
        arrow(element("div", node("Attr", ["onClick"], [arrow(call("mystery"))]))),
      );
      const api = variable("api", object(prop("go", ident("go"))));
      const app = (...handlers: readonly DeclNode[]) =>
        component(
          "App",
          node(
            "Return",
            [],
            [element("div"), ...handlers.map((handler) => event("onClick", handler))],
          ),
        );
      const evidence = [go, api, app(member(ident("api"), "go"))];
      const required = [go, api, app(member(ident("api"), "go"), ident("go"))];
      const fresh = (declarations: readonly DeclNode[]) => derive(...structuredClone(declarations));
      expect(derive(...evidence).status).toBe("admitted");
      expect(derive(...required)).toMatchObject({
        status: "refused",
        refusal: { diagnostic: { code: "KST_INLINE_HANDLER_INVALID", name: "mystery" } },
      });
      expect(derive(...required)).toEqual(fresh(required));
      expect(derive(...evidence)).toEqual(fresh(evidence));
    });

    test("one body node shared by two owners keeps each owner's occurrences", () => {
      const body = node("Return", [], [event("onClick", arrow(call("save")))]);
      const owned = (name: string) =>
        node(
          "ComponentDecl",
          [name],
          [node("Missing"), node("Missing"), block(body), node("Missing")],
        );
      const result = derive(save, owned("A"), owned("B"));
      expect(result.status).toBe("admitted");
      if (result.status !== "admitted") return;
      const owners = new Set(
        [...result.admittedCallableOccurrences.values()].map(
          (fact) => fact.occurrence.owner.localName,
        ),
      );
      expect(owners).toEqual(new Set(["A", "B", "save"]));
      expect(derive(save, owned("A"), owned("B"))).toEqual(
        derive(...structuredClone([save, owned("A"), owned("B")])),
      );
    });

    test("a server function held by a member is not followed", () => {
      const server = node(
        "InlineServerFunction",
        [],
        [node("ParamList"), node("Missing"), block(), node("Missing")],
      );
      const keys = rows(
        variable("api", object(prop("run", server), prop("press", arrow(call("save"))))),
        arrow(
          block(
            node("ExprStmt", [], [memberCall(member(ident("api"), "run"))]),
            node("ExprStmt", [], [memberCall(member(ident("api"), "press"))]),
          ),
        ),
      );
      expect(keys).toEqual(expect.arrayContaining([inApp(1, 0), saveKey]));
      expect(keys).not.toContain(inApp(0, 0));
    });

    test("a name bound by a module-scope destructuring declaration traces under the declaration's first name", () => {
      const pair = node(
        "VarDecl",
        ["const"],
        [node("ArrayPattern", [], [ident("n"), ident("setN")]), node("Missing"), call("makePair")],
      );
      const makePair = fn(
        "makePair",
        block(
          node("Return", [], [node("ArrayLit", [], [arrow(ident("window")), arrow(call("save"))])]),
        ),
      );
      for (const name of ["n", "setN"]) {
        const result = derive(
          save,
          makePair,
          pair,
          component("App", node("Return", [], [event("onClick", ident(name))])),
        );
        expect(result.status, name).toBe("admitted");
        if (result.status !== "admitted") continue;
        expect([...result.retainedClosures.keys()], name).toContain(
          canonicalClosureOccurrenceKey({
            owner: { modulePath: PATH, localName: "n" },
            occurrencePath: [2],
            role: "read",
          }),
        );
      }
    });

    test("a receiver that is not a visible const literal records nothing for the member", () => {
      const press = prop("press", arrow(call("save")));
      const handler = member(ident("api"), "press");
      const make = fn("make", block(node("Return", [], [object(press)])));
      for (const [api, ...moduleScope] of [
        // A reassignable binding.
        [node("VarDecl", ["let"], [ident("api"), node("Missing"), object(press)])],
        // A spread or a computed key may replace the property.
        [
          variable("api", object(press, node("Spread", [], [ident("extra")]))),
          variable("extra", object()),
        ],
        [
          variable(
            "api",
            object(press, node("ComputedProp", [], [ident("key"), node("NumLit", ["1"])])),
          ),
          variable("key", node("StrLit", ["press"])),
        ],
        // A call result.
        [variable("api", call("make")), make],
      ] as const) {
        const keys = rows(api!, handler, ...moduleScope);
        expect(keys.filter((key) => key.includes(":AppC"))).toEqual([]);
        expect(keys).not.toContain(saveKey);
      }
    });
  });

  test("a projected semantic root never appears in retained callable facts", () => {
    const server = fn("load", block(node("Return", [], [node("NumLit", ["1"])])), "server");
    const result = deriveRetainedCallableFacts({
      files: [{ path: PATH, module: node("Module", [], [server]), imports: [] }],
      semanticRoots: {
        projected: [
          {
            owner: { modulePath: PATH, localName: "load" },
            occurrencePath: [],
            role: "callable",
          },
        ],
      },
    });

    expect(result.status).toBe("admitted");
    if (result.status !== "admitted") return;
    expect(result.projectedClosures.size).toBe(1);
    expect(result.admittedCallableOccurrences.size).toBe(0);
  });
});

describe("closure analysis reuse", () => {
  const HELPERS = "app/helpers.ts";
  const frozen = (value: DeclNode): DeclNode =>
    Object.freeze({
      ...value,
      atoms: Object.freeze([...value.atoms]),
      children: Object.freeze(value.children.map(frozen)),
    });
  const statement = (name: string): DeclNode => node("ExprStmt", [], [call(name)]);
  // Each change makes a new module node; unchanged declarations keep their nodes, as NF does.
  const first = frozen(fn("first", block()));
  const second = frozen(fn("second", block()));
  const helpers = (callee: string): DeclNode =>
    frozen(
      node(
        "Module",
        [],
        [{ ...fn("helper", block(statement(callee))), exported: true }, first, second],
      ),
    );
  const main = frozen(
    node(
      "Module",
      [],
      [
        component("App", node("Return", [], [event("onClick", arrow(call("helper")))])),
        component("Other", node("Return", [], [event("onClick", arrow(call("local")))])),
        fn("local", block()),
      ],
    ),
  );
  const counted = <T>(run: () => T): { readonly value: T; readonly reused: number } => {
    const sink = globalThis as { __karstWorkSinkV1?: unknown };
    let reused = 0;
    sink.__karstWorkSinkV1 = {
      count: (name: string, amount: number) => {
        if (name === "nf-core.closure-analysis.reused") reused += amount;
      },
      span: () => {},
      mark: () => {},
    };
    try {
      return { value: run(), reused };
    } finally {
      delete sink.__karstWorkSinkV1;
    }
  };
  const ledger = (helpersModule: DeclNode): readonly string[] => {
    const result = deriveRetainedCallableFacts({
      files: [
        {
          path: PATH,
          module: main,
          imports: [{ local: "helper", imported: "helper", specifier: "./helpers" }],
        },
        { path: HELPERS, module: helpersModule, imports: [] },
      ],
    });
    if (result.status !== "admitted") throw new Error(result.refusal.diagnostic.code);
    return [...result.admittedCallableOccurrences.values()]
      .map(
        ({ occurrence }) =>
          `${occurrence.owner.modulePath}#${occurrence.owner.localName}@${occurrence.occurrencePath.join(".")}`,
      )
      .sort();
  };

  test("reuses an unchanged closure and analyzes again one that reads a changed declaration", () => {
    const before = counted(() => ledger(helpers("first")));
    expect(before.value).toEqual(
      expect.arrayContaining([`${HELPERS}#first@`, `${HELPERS}#helper@`]),
    );
    expect(before.value).not.toContain(`${HELPERS}#second@`);

    // `App`'s handler keeps its node, but `helper`, which it reaches, now calls `second`.
    const after = counted(() => ledger(helpers("second")));
    expect(after.value).toEqual(
      expect.arrayContaining([`${HELPERS}#second@`, `${HELPERS}#helper@`]),
    );
    expect(after.value).not.toContain(`${HELPERS}#first@`);
    // `Other`'s handler and `local` read nothing that changed.
    expect(after.reused).toBeGreaterThanOrEqual(2);
    expect(counted(() => ledger(helpers("second"))).value).toEqual(after.value);
  });
});
