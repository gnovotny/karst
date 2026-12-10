import { expect, test } from "vitest";

import {
  analyzeClosure,
  buildDeclIndex,
  canonicalClosureOccurrenceKey,
  type ClosureAnalysisDiagnostic,
  type DeclNode,
  type NormKind,
} from "../src/index";
import { typeAnnFrom } from "./type-text";

const node = (
  kind: NormKind,
  atoms: readonly string[] = [],
  children: readonly DeclNode[] = [],
): DeclNode => ({ kind, atoms, children });

const ident = (name: string): DeclNode => node("Ident", [name]);
const block = (...statements: readonly DeclNode[]): DeclNode => node("Block", [], statements);
const arrow = (body: DeclNode): DeclNode =>
  node("Arrow", [], [node("ParamList"), node("Missing"), body, node("Missing")]);
const event = (handler: DeclNode): DeclNode =>
  node(
    "Return",
    [],
    [
      node(
        "Element",
        ["button"],
        [
          node("AttrList", [], [node("Attr", ["onClick"], [handler])]),
          node("Missing"),
          node("Missing"),
        ],
      ),
    ],
  );
const variable = (binding: "const" | "let", name: string, initializer: DeclNode): DeclNode =>
  node("VarDecl", [binding], [ident(name), node("Missing"), initializer]);
const closedLocalRead = (): DeclNode =>
  node(
    "Call",
    [],
    [
      node(
        "Arrow",
        [],
        [
          node("ParamList", [], [node("Param", ["value"], [node("Missing"), node("Missing")])]),
          node("Missing"),
          ident("value"),
          node("Missing"),
        ],
      ),
      node("Missing"),
      node("NumLit", ["1"]),
    ],
  );

test("closure diagnostics discriminate code, fault, and repair", () => {
  const userDiagnostic: Extract<
    ClosureAnalysisDiagnostic,
    { readonly code: "KST_INLINE_HANDLER_INVALID" }
  > = {
    code: "KST_INLINE_HANDLER_INVALID",
    fault: "user",
    reason: "unresolved-ref",
    name: "missing",
    repair: {
      id: "fix-lifted-node",
      params: { reason: "unresolved-ref", name: "missing" },
    },
  };
  const systemDiagnostic: Extract<
    ClosureAnalysisDiagnostic,
    { readonly code: "KST_INLINE_HANDLER_ID_MISMATCH" }
  > = {
    code: "KST_INLINE_HANDLER_ID_MISMATCH",
    fault: "system",
    reason: "provenance-mismatch",
    repair: {
      id: "report-system-fault",
      params: { reason: "provenance-mismatch" },
    },
  };

  expect(userDiagnostic.repair.id).toBe("fix-lifted-node");
  expect(systemDiagnostic.repair.id).toBe("report-system-fault");
});

test("a retained non-event read defers an absent semantic reference to its owner resolver", () => {
  const app = node(
    "ComponentDecl",
    ["App"],
    [node("Missing"), node("Missing"), block(event(ident("helper"))), node("Missing")],
  );
  const index = buildDeclIndex([
    {
      path: "app/main.tsx",
      module: node("Module", [], [app]),
    },
  ]);
  const occurrence = {
    owner: { modulePath: "app/main.tsx", localName: "App" },
    occurrencePath: [2, 0, 0, 0, 0, 0],
    role: "read" as const,
  };

  expect(
    analyzeClosure({
      occurrence,
      environment: { declIndex: index },
      placement: "retained-source",
    }),
  ).toMatchObject({
    status: "admitted",
    deferredSemanticReferences: [{ name: "helper" }],
  });
  expect(
    analyzeClosure({
      occurrence,
      environment: { declIndex: index, handlerSite: "jsx:root.onClick" },
      placement: "retained-source",
    }),
  ).toMatchObject({
    status: "refused",
    diagnostic: { reason: "unresolved-ref", name: "helper" },
  });
});

// #1243: a free read of a name outside the known-global table, with no provider, refuses as
// unbound, so no accepted module reads a name a later project export could bind. `status` is a
// deprecated DOM global the gate's lib still declares (`window.status`) but no admission table
// holds; `confirm` is a pinned open-client ambient. On the default tiers a capability namespace
// defers only when it is a server global (`process`, judged later by placement); `require` (an
// ambient-authority root no tier holds) and the former lowering root `t` refuse.
const ambientRoots = new Set(["process", "require", "t"]);
const refusedRead = (name: string) =>
  ({
    status: "refused",
    diagnostic: { code: "KST_INLINE_HANDLER_INVALID", reason: "unresolved-ref", name },
  }) as const;

test.each([
  ["confirm", { status: "admitted" }],
  ["process", { status: "admitted" }],
  ["status", refusedRead("status")],
  ["require", refusedRead("require")],
  ["t", refusedRead("t")],
] as const)("a client handler's free read of %s", (name, expected) => {
  const app = node(
    "ComponentDecl",
    ["App"],
    [node("Missing"), node("Missing"), block(event(arrow(ident(name)))), node("Missing")],
  );
  const index = buildDeclIndex([{ path: "app/main.tsx", module: node("Module", [], [app]) }]);
  expect(
    analyzeClosure({
      occurrence: {
        owner: { modulePath: "app/main.tsx", localName: "App" },
        occurrencePath: [2, 0, 0, 0, 0, 0],
        role: "callable",
      },
      environment: {
        declIndex: index,
        handlerSite: "jsx:root.onClick",
        isCapabilityNamespace: (candidate) => ambientRoots.has(candidate),
        isProjectedAmbientName: (candidate) => candidate === "process",
      },
      placement: "retained-source",
    }),
  ).toMatchObject(expected);
});

test.each([
  ["process", { status: "admitted" }],
  ["status", refusedRead("status")],
  ["require", refusedRead("require")],
] as const)("a server function's free read of %s", (name, expected) => {
  const server = node(
    "FuncDecl",
    ["load", "server"],
    [node("ParamList"), node("Missing"), block(node("Return", [], [ident(name)])), node("Missing")],
  );
  const index = buildDeclIndex([{ path: "app/server.ts", module: node("Module", [], [server]) }]);
  expect(
    analyzeClosure({
      occurrence: {
        owner: { modulePath: "app/server.ts", localName: "load" },
        occurrencePath: [],
        role: "callable",
      },
      environment: {
        declIndex: index,
        isCapabilityNamespace: (candidate) => ambientRoots.has(candidate),
        isProjectedAmbientName: (candidate) => candidate === "process",
      },
      placement: "projected-runtime",
    }),
  ).toMatchObject(expected);
});

// Injected-only code still defers a capability namespace to the later ambient-authority check.
test.each([
  [true, { status: "admitted" }],
  [false, refusedRead("require")],
] as const)("an injected-only callable's free require (deferral %s)", (deferred, expected) => {
  const action = node(
    "CoreActionDecl",
    ["save"],
    [node("Call", [], [ident("action"), node("Missing"), arrow(ident("require"))])],
  );
  const index = buildDeclIndex([{ path: "app/actions.ts", module: node("Module", [], [action]) }]);
  expect(
    analyzeClosure({
      occurrence: {
        owner: { modulePath: "app/actions.ts", localName: "save" },
        occurrencePath: [0, 2],
        role: "callable",
      },
      environment: {
        declIndex: index,
        ...(deferred
          ? { isCapabilityNamespace: (candidate: string) => candidate === "require" }
          : {}),
      },
      placement: "projected-runtime",
    }),
  ).toMatchObject(expected);
});

test("retained compiled closure resolves an opaque local without a capture recipe", () => {
  const handler = arrow(ident("handle"));
  const app = node(
    "ComponentDecl",
    ["App"],
    [
      node("Missing"),
      node("Missing"),
      block(
        variable("const", "handle", node("Call", [], [ident("makeHandle"), node("Missing")])),
        node(
          "Return",
          [],
          [
            node(
              "Element",
              ["button"],
              [
                node("AttrList", [], [node("Attr", ["onClick"], [handler])]),
                node("Missing"),
                node("Missing"),
              ],
            ),
          ],
        ),
      ),
      node("Missing"),
    ],
  );
  const index = buildDeclIndex([{ path: "app/main.tsx", module: node("Module", [], [app]) }]);

  const result = analyzeClosure({
    occurrence: {
      owner: { modulePath: "app/main.tsx", localName: "App" },
      occurrencePath: [2, 1, 0, 0, 0, 0],
      role: "callable",
    },
    environment: { declIndex: index },
    placement: "retained-source",
  });

  expect(result).toMatchObject({
    status: "admitted",
    disposition: "retained-compiled",
    occurrence: {
      owner: { modulePath: "app/main.tsx", localName: "App" },
      occurrencePath: [2, 1, 0, 0, 0, 0],
      role: "callable",
    },
    dependencies: [
      {
        scope: "occurrence",
        reference: { name: "handle", occurrencePath: [2] },
        resolution: {
          status: "bound",
          layer: "lexical",
          origin: "local",
          target: {
            kind: "lexical",
            owner: { modulePath: "app/main.tsx", localName: "App" },
            occurrencePath: [2, 0, 0],
            localName: "handle",
          },
        },
      },
    ],
  });
  expect(result).not.toHaveProperty("plan");
});

test("retained compiled closure keeps a mutable binding live", () => {
  const handler = arrow(ident("current"));
  const app = node(
    "ComponentDecl",
    ["App"],
    [
      node("Missing"),
      node("Missing"),
      block(
        variable("let", "current", node("NullLit")),
        node(
          "Return",
          [],
          [
            node(
              "Element",
              ["button"],
              [
                node("AttrList", [], [node("Attr", ["onClick"], [handler])]),
                node("Missing"),
                node("Missing"),
              ],
            ),
          ],
        ),
      ),
      node("Missing"),
    ],
  );
  const index = buildDeclIndex([{ path: "app/main.tsx", module: node("Module", [], [app]) }]);

  const result = analyzeClosure({
    occurrence: {
      owner: { modulePath: "app/main.tsx", localName: "App" },
      occurrencePath: [2, 1, 0, 0, 0, 0],
      role: "callable",
    },
    environment: { declIndex: index },
    placement: "retained-source",
  });

  expect(result).toMatchObject({
    status: "admitted",
    disposition: "retained-compiled",
    dependencies: [
      {
        reference: { name: "current" },
        resolution: {
          target: {
            kind: "lexical",
            occurrencePath: [2, 0, 0],
            localName: "current",
            bindingKind: "let",
          },
        },
      },
    ],
  });
  expect(result).not.toHaveProperty("plan");
});

test("compiled-client ownership retains a direct onCleanup callback", () => {
  const cleanup = arrow(ident("resource"));
  const app = node(
    "ComponentDecl",
    ["App"],
    [
      node("Missing"),
      node("Missing"),
      block(
        variable("const", "resource", node("Call", [], [ident("makeResource"), node("Missing")])),
        node("ExprStmt", [], [node("Call", [], [ident("onCleanup"), node("Missing"), cleanup])]),
      ),
      node("Missing"),
    ],
  );
  const index = buildDeclIndex([
    {
      path: "app/main.tsx",
      module: node("Module", [], [app]),
    },
  ]);

  expect(
    analyzeClosure({
      occurrence: {
        owner: { modulePath: "app/main.tsx", localName: "App" },
        occurrencePath: [2, 1, 0, 2],
        role: "callable",
      },
      environment: { declIndex: index },
      placement: "retained-source",
    }),
  ).toMatchObject({
    status: "admitted",
    disposition: "retained-compiled",
    dependencies: [
      expect.objectContaining({
        reference: expect.objectContaining({ name: "resource" }),
      }),
    ],
  });
});

test("compiled-client ownership retains a named cleanup read and helper", () => {
  const app = node(
    "ComponentDecl",
    ["App"],
    [
      node("Missing"),
      node("Missing"),
      block(
        variable("const", "resource", node("Call", [], [ident("makeResource"), node("Missing")])),
        variable("const", "cleanup", arrow(ident("resource"))),
        node(
          "ExprStmt",
          [],
          [node("Call", [], [ident("onCleanup"), node("Missing"), ident("cleanup")])],
        ),
      ),
      node("Missing"),
    ],
  );
  const index = buildDeclIndex([
    {
      path: "app/main.tsx",
      module: node("Module", [], [app]),
    },
  ]);

  const result = analyzeClosure({
    occurrence: {
      owner: { modulePath: "app/main.tsx", localName: "App" },
      occurrencePath: [2, 2, 0, 2],
      role: "read",
    },
    environment: { declIndex: index },
    placement: "retained-source",
  });

  expect(result).toMatchObject({ status: "admitted", disposition: "retained-compiled" });
  if (result.status !== "admitted") return;
  expect(result.dependencies).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ reference: expect.objectContaining({ name: "cleanup" }) }),
      expect.objectContaining({
        scope: expect.objectContaining({ helper: expect.any(Object) }),
        reference: expect.objectContaining({ name: "resource" }),
      }),
    ]),
  );
  expect(result.reachedCallables).toEqual([
    {
      owner: { modulePath: "app/main.tsx", localName: "App" },
      occurrencePath: [2, 1, 2],
      role: "callable",
    },
  ]);
});

test("compiled-client ownership retains an ordinary nested callback", () => {
  const callback = arrow(ident("value"));
  const app = node(
    "ComponentDecl",
    ["App"],
    [
      node("Missing"),
      node("Missing"),
      block(
        variable("const", "value", node("StrLit", ["ready"])),
        node("ExprStmt", [], [node("Call", [], [ident("register"), node("Missing"), callback])]),
      ),
      node("Missing"),
    ],
  );
  const index = buildDeclIndex([
    {
      path: "app/main.tsx",
      module: node("Module", [], [app]),
    },
  ]);

  expect(
    analyzeClosure({
      occurrence: {
        owner: { modulePath: "app/main.tsx", localName: "App" },
        occurrencePath: [2, 1, 0, 2],
        role: "callable",
      },
      environment: { declIndex: index },
      placement: "retained-source",
    }),
  ).toMatchObject({ status: "admitted", disposition: "retained-compiled" });
});

test("a compiled top-level VarDecl closure retains its module-local dependency", () => {
  const resource = variable("const", "resource", node("StrLit", ["ready"]));
  const cleanup = variable("const", "cleanup", arrow(ident("resource")));
  const index = buildDeclIndex([
    {
      path: "app/main.tsx",
      module: node("Module", [], [resource, cleanup]),
    },
  ]);

  expect(
    analyzeClosure({
      occurrence: {
        owner: { modulePath: "app/main.tsx", localName: "cleanup" },
        occurrencePath: [2],
        role: "callable",
      },
      environment: { declIndex: index },
      placement: "retained-source",
    }),
  ).toMatchObject({
    status: "admitted",
    disposition: "retained-compiled",
    dependencies: [
      expect.objectContaining({
        reference: expect.objectContaining({ name: "resource" }),
        resolution: expect.objectContaining({
          target: { modulePath: "app/main.tsx", localName: "resource" },
        }),
      }),
    ],
  });
});

test("retained compiled closure resolves the innermost nested shadow", () => {
  const handler = arrow(ident("value"));
  const app = node(
    "ComponentDecl",
    ["App"],
    [
      node("Missing"),
      node("Missing"),
      block(
        variable("const", "value", node("StrLit", ["outer"])),
        block(variable("const", "value", node("StrLit", ["inner"])), event(handler)),
      ),
      node("Missing"),
    ],
  );
  const index = buildDeclIndex([{ path: "app/main.tsx", module: node("Module", [], [app]) }]);

  const result = analyzeClosure({
    occurrence: {
      owner: { modulePath: "app/main.tsx", localName: "App" },
      occurrencePath: [2, 1, 1, 0, 0, 0, 0],
      role: "callable",
    },
    environment: { declIndex: index },
    placement: "retained-source",
  });

  expect(result).toMatchObject({
    status: "admitted",
    dependencies: [
      {
        resolution: {
          target: {
            kind: "lexical",
            occurrencePath: [2, 1, 0, 0],
            localName: "value",
          },
        },
      },
    ],
  });
});

test("retained callable resolves a forward deferred read", () => {
  const handler = arrow(ident("later"));
  const app = node(
    "ComponentDecl",
    ["App"],
    [
      node("Missing"),
      node("Missing"),
      block(
        event(handler),
        variable("const", "later", node("Call", [], [ident("makeValue"), node("Missing")])),
        node("Return", [], [ident("handler")]),
      ),
      node("Missing"),
    ],
  );
  const index = buildDeclIndex([{ path: "app/main.tsx", module: node("Module", [], [app]) }]);

  const result = analyzeClosure({
    occurrence: {
      owner: { modulePath: "app/main.tsx", localName: "App" },
      occurrencePath: [2, 0, 0, 0, 0, 0],
      role: "callable",
    },
    environment: { declIndex: index },
    placement: "retained-source",
  });

  expect(result).toMatchObject({
    status: "admitted",
    disposition: "retained-compiled",
    occurrence: { role: "callable" },
    dependencies: [
      {
        reference: { name: "later" },
        resolution: {
          target: {
            kind: "lexical",
            occurrencePath: [2, 1, 0],
            localName: "later",
            bindingKind: "const",
          },
        },
      },
    ],
  });
});

test("retained callable includes parameter-default dependencies", () => {
  const handler = node(
    "Arrow",
    [],
    [
      node("ParamList", [], [node("Param", ["value"], [node("Missing"), ident("opaqueDefault")])]),
      node("Missing"),
      ident("value"),
      node("Missing"),
    ],
  );
  const app = node(
    "ComponentDecl",
    ["App"],
    [
      node("Missing"),
      node("Missing"),
      block(
        variable(
          "const",
          "opaqueDefault",
          node("Call", [], [ident("makeOpaque"), node("Missing")]),
        ),
        event(handler),
      ),
      node("Missing"),
    ],
  );
  const index = buildDeclIndex([{ path: "app/main.tsx", module: node("Module", [], [app]) }]);

  const result = analyzeClosure({
    occurrence: {
      owner: { modulePath: "app/main.tsx", localName: "App" },
      occurrencePath: [2, 1, 0, 0, 0, 0],
      role: "callable",
    },
    environment: { declIndex: index },
    placement: "retained-source",
  });

  expect(result).toMatchObject({
    status: "admitted",
    dependencies: [
      {
        reference: { name: "opaqueDefault", occurrencePath: [0, 0, 1] },
        resolution: {
          target: {
            kind: "lexical",
            localName: "opaqueDefault",
            occurrencePath: [2, 0, 0],
          },
        },
      },
    ],
  });
});

test("projected callable strictly checks parameter-default dependencies", () => {
  const handler = node(
    "Arrow",
    [],
    [
      node("ParamList", [], [node("Param", ["value"], [node("Missing"), ident("opaqueDefault")])]),
      node("Missing"),
      ident("value"),
      node("Missing"),
    ],
  );
  const server = node(
    "FuncDecl",
    ["load", "server"],
    [
      node("ParamList"),
      node("Missing"),
      block(
        variable(
          "const",
          "opaqueDefault",
          node("Call", [], [ident("makeOpaque"), node("Missing")]),
        ),
        node("Return", [], [handler]),
      ),
      node("Missing"),
    ],
  );
  const index = buildDeclIndex([{ path: "app/server.ts", module: node("Module", [], [server]) }]);

  expect(
    analyzeClosure({
      occurrence: {
        owner: { modulePath: "app/server.ts", localName: "load" },
        occurrencePath: [2, 1, 0],
        role: "callable",
      },
      environment: { declIndex: index },
      placement: "projected-runtime",
    }),
  ).toMatchObject({
    status: "refused",
    diagnostic: {
      code: "KST_INLINE_HANDLER_INVALID",
      reason: "unresolved-ref",
      name: "opaqueDefault",
    },
  });
});

test("caller-supplied retained placement cannot widen a server owner", () => {
  const nested = arrow(ident("opaque"));
  const server = node(
    "FuncDecl",
    ["load", "server"],
    [
      node("ParamList"),
      node("Missing"),
      block(
        variable("const", "opaque", node("Call", [], [ident("makeOpaque"), node("Missing")])),
        node("Return", [], [nested]),
      ),
      node("Missing"),
    ],
  );
  const index = buildDeclIndex([{ path: "app/server.ts", module: node("Module", [], [server]) }]);

  const occurrence = {
    owner: { modulePath: "app/server.ts", localName: "load" },
    occurrencePath: [2, 1, 0],
    role: "callable" as const,
  };
  expect(
    analyzeClosure({
      occurrence,
      environment: { declIndex: index },
      placement: "projected-runtime",
    }),
  ).toMatchObject({
    status: "refused",
    diagnostic: {
      code: "KST_INLINE_HANDLER_INVALID",
      reason: "unresolved-ref",
      name: "opaque",
    },
  });
  expect(
    analyzeClosure({
      occurrence,
      environment: { declIndex: index },
      placement: "retained-source",
    }),
  ).toEqual({
    status: "refused",
    occurrence: {
      owner: { modulePath: "app/server.ts", localName: "load" },
      occurrencePath: [2, 1, 0],
      role: "callable",
    },
    diagnostic: {
      code: "KST_INLINE_HANDLER_ID_MISMATCH",
      fault: "system",
      reason: "provenance-mismatch",
      repair: {
        id: "report-system-fault",
        params: { reason: "provenance-mismatch" },
      },
    },
  });
});

test("caller-supplied retained placement cannot widen an injected-only owner", () => {
  const source = node(
    "InlineServerCallableDecl",
    ["load"],
    [
      node("ParamList"),
      node("Missing"),
      block(node("Return", [], [arrow(node("NumLit", ["1"]))])),
      node("Missing"),
    ],
  );
  const index = buildDeclIndex([{ path: "app/server.ts", module: node("Module", [], [source]) }]);

  expect(
    analyzeClosure({
      occurrence: {
        owner: { modulePath: "app/server.ts", localName: "load" },
        occurrencePath: [2, 0, 0],
        role: "callable",
      },
      environment: { declIndex: index },
      placement: "retained-source",
    }),
  ).toMatchObject({
    status: "refused",
    diagnostic: {
      code: "KST_INLINE_HANDLER_ID_MISMATCH",
      reason: "provenance-mismatch",
    },
  });
});

test("retained closure resolves an import alias and its helper dependencies in the owner", () => {
  const token = variable("const", "token", node("Call", [], [ident("makeToken"), node("Missing")]));
  const helper = node(
    "FuncDecl",
    ["helper"],
    [
      node("ParamList"),
      node("Missing"),
      block(node("Return", [], [ident("token")])),
      node("Missing"),
    ],
  );
  const handler = arrow(node("Call", [], [ident("run"), node("Missing")]));
  const app = node(
    "ComponentDecl",
    ["App"],
    [node("Missing"), node("Missing"), block(event(handler)), node("Missing")],
  );
  const index = buildDeclIndex([
    {
      path: "app/main.tsx",
      module: node("Module", [], [app]),
      imports: [{ local: "run", imported: "helper", specifier: "../lib/helper" }],
    },
    {
      path: "lib/helper.ts",
      module: node("Module", [], [{ ...helper, exported: true }]),
      imports: [{ local: "token", imported: "token", specifier: "./token" }],
    },
    {
      path: "lib/token.ts",
      module: node("Module", [], [{ ...token, exported: true }]),
    },
  ]);

  const result = analyzeClosure({
    occurrence: {
      owner: { modulePath: "app/main.tsx", localName: "App" },
      occurrencePath: [2, 0, 0, 0, 0, 0],
      role: "callable",
    },
    environment: { declIndex: index },
    placement: "retained-source",
  });

  expect(result).toMatchObject({ status: "admitted", disposition: "retained-compiled" });
  if (result.status !== "admitted") return;
  expect(result.dependencies).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        scope: "occurrence",
        reference: { name: "run", kind: "call", path: [], occurrencePath: [2, 0] },
        resolution: expect.objectContaining({
          target: { modulePath: "lib/helper.ts", localName: "helper" },
        }),
      }),
      expect.objectContaining({
        scope: {
          helper: {
            owner: { modulePath: "lib/helper.ts", localName: "helper" },
            occurrencePath: [],
          },
        },
        reference: { name: "token", kind: "name", path: [], occurrencePath: [2, 0, 0] },
        resolution: expect.objectContaining({
          target: { modulePath: "lib/token.ts", localName: "token" },
        }),
      }),
    ]),
  );
  expect(result.reachedCallables).toEqual([
    {
      owner: { modulePath: "lib/helper.ts", localName: "helper" },
      occurrencePath: [],
      role: "callable",
    },
  ]);
});

test("retained closure records a resolved library import dependency", () => {
  const handler = arrow(node("Call", [], [ident("libraryHandler"), node("Missing")]));
  const app = node(
    "ComponentDecl",
    ["App"],
    [node("Missing"), node("Missing"), block(event(handler)), node("Missing")],
  );
  const index = buildDeclIndex([{ path: "app/main.tsx", module: node("Module", [], [app]) }]);

  const result = analyzeClosure({
    occurrence: {
      owner: { modulePath: "app/main.tsx", localName: "App" },
      occurrencePath: [2, 0, 0, 0, 0, 0],
      role: "callable",
    },
    environment: {
      declIndex: index,
      isResolvedImportLocal: (name) => name === "libraryHandler",
    },
    placement: "retained-source",
  });

  expect(result).toMatchObject({
    status: "admitted",
    dependencies: [
      {
        scope: "occurrence",
        reference: { name: "libraryHandler", kind: "call" },
        resolution: {
          status: "bound",
          layer: "module-import",
          origin: "import",
          target: {
            kind: "external-import",
            modulePath: "app/main.tsx",
            localName: "libraryHandler",
          },
          namespace: "legal",
        },
      },
    ],
  });
});

test("retained closure refuses a binding that exists only in a sibling scope", () => {
  const handler = arrow(ident("siblingOnly"));
  const app = node(
    "ComponentDecl",
    ["App"],
    [
      node("Missing"),
      node("Missing"),
      block(block(variable("const", "siblingOnly", node("NumLit", ["1"]))), block(event(handler))),
      node("Missing"),
    ],
  );
  const index = buildDeclIndex([{ path: "app/main.tsx", module: node("Module", [], [app]) }]);

  const result = analyzeClosure({
    occurrence: {
      owner: { modulePath: "app/main.tsx", localName: "App" },
      occurrencePath: [2, 1, 0, 0, 0, 0, 0],
      role: "callable",
    },
    environment: { declIndex: index },
    placement: "retained-source",
  });

  expect(result).toEqual({
    status: "refused",
    occurrence: {
      owner: { modulePath: "app/main.tsx", localName: "App" },
      occurrencePath: [2, 1, 0, 0, 0, 0, 0],
      role: "callable",
    },
    diagnostic: {
      code: "KST_INLINE_HANDLER_INVALID",
      fault: "user",
      reason: "unresolved-ref",
      name: "siblingOnly",
      repair: {
        id: "fix-lifted-node",
        params: { reason: "unresolved-ref", name: "siblingOnly" },
      },
    },
  });
});

test("equal-content closures keep distinct canonical occurrence identities", () => {
  const sharedHandler = arrow(ident("value"));
  const app = node(
    "ComponentDecl",
    ["App"],
    [
      node("Missing"),
      node("Missing"),
      block(
        variable("const", "value", node("NumLit", ["1"])),
        event(sharedHandler),
        event(sharedHandler),
      ),
      node("Missing"),
    ],
  );
  const index = buildDeclIndex([{ path: "app/main.tsx", module: node("Module", [], [app]) }]);
  const analyzeAt = (occurrencePath: readonly number[]) =>
    analyzeClosure({
      occurrence: {
        owner: { modulePath: "app/main.tsx", localName: "App" },
        occurrencePath,
        role: "callable" as const,
      },
      environment: { declIndex: index },
      placement: "retained-source" as const,
    });

  const left = analyzeAt([2, 1, 0, 0, 0, 0]);
  const right = analyzeAt([2, 2, 0, 0, 0, 0]);

  expect(left).toMatchObject({ status: "admitted", disposition: "retained-compiled" });
  expect(right).toMatchObject({ status: "admitted", disposition: "retained-compiled" });
  expect(canonicalClosureOccurrenceKey(left.occurrence)).not.toBe(
    canonicalClosureOccurrenceKey(right.occurrence),
  );
});

test("the same opaque dependency remains a strict projected refusal", () => {
  const handler = arrow(ident("opaque"));
  const app = node(
    "ComponentDecl",
    ["App"],
    [
      node("Missing"),
      node("Missing"),
      block(
        variable("const", "opaque", node("Call", [], [ident("makeOpaque"), node("Missing")])),
        event(handler),
      ),
      node("Missing"),
    ],
  );
  const server = node(
    "FuncDecl",
    ["load", "server"],
    [
      node("ParamList"),
      node("Missing"),
      block(
        variable("const", "opaque", node("Call", [], [ident("makeOpaque"), node("Missing")])),
        node("Return", [], [handler]),
      ),
      node("Missing"),
    ],
  );
  const index = buildDeclIndex([
    { path: "app/main.tsx", module: node("Module", [], [app]) },
    { path: "app/server.ts", module: node("Module", [], [server]) },
  ]);
  const retainedOccurrence = {
    owner: { modulePath: "app/main.tsx", localName: "App" },
    occurrencePath: [2, 1, 0, 0, 0, 0],
    role: "callable" as const,
  };
  const projectedOccurrence = {
    owner: { modulePath: "app/server.ts", localName: "load" },
    occurrencePath: [2, 1, 0],
    role: "callable" as const,
  };

  const retained = analyzeClosure({
    occurrence: retainedOccurrence,
    environment: { declIndex: index },
    placement: "retained-source",
  });
  const projected = analyzeClosure({
    occurrence: projectedOccurrence,
    environment: { declIndex: index },
    placement: "projected-runtime",
  });

  expect(retained).toMatchObject({
    status: "admitted",
    disposition: "retained-compiled",
  });
  expect(retained).not.toHaveProperty("plan");
  expect(projected).toEqual({
    status: "refused",
    occurrence: projectedOccurrence,
    diagnostic: {
      code: "KST_INLINE_HANDLER_INVALID",
      fault: "user",
      reason: "unresolved-ref",
      name: "opaque",
      repair: {
        id: "fix-lifted-node",
        params: { reason: "unresolved-ref", name: "opaque" },
      },
    },
  });
});

test("projected closure returns a valid strict capture plan", () => {
  const handler = arrow(ident("label"));
  const projected = node(
    "InlineServerCallableDecl",
    ["load"],
    [node("ParamList"), node("Missing"), block(node("Return", [], [handler])), node("Missing")],
  );
  const app = node(
    "ComponentDecl",
    ["App"],
    [
      node("Missing"),
      node("Missing"),
      block(variable("const", "label", node("StrLit", ["ready"])), projected),
      node("Missing"),
    ],
  );
  const index = buildDeclIndex([{ path: "app/main.tsx", module: node("Module", [], [app]) }]);

  const result = analyzeClosure({
    occurrence: {
      owner: { modulePath: "app/main.tsx", localName: "App" },
      occurrencePath: [2, 1, 2, 0, 0],
      role: "callable",
    },
    environment: { declIndex: index },
    placement: "projected-runtime",
  });

  expect(result).toMatchObject({
    status: "admitted",
    disposition: "projected",
    plan: {
      refusals: [],
      captures: [
        expect.objectContaining({
          classification: "const-value",
          target: {
            kind: "body-decl",
            component: { modulePath: "app/main.tsx", localName: "App" },
            localName: "label",
          },
        }),
      ],
      recipe: {
        projections: [expect.objectContaining({ kind: "const-value" })],
      },
    },
  });
});

test("an evaluated server-module export keeps module bindings instead of serializing captures", () => {
  const state = variable("let", "calls", node("NumLit", ["0"]));
  const callable = node(
    "Arrow",
    ["async"],
    [
      node("ParamList"),
      typeAnnFrom("Promise<string>", node),
      block(
        node("Return", [], [node("Call", [], [ident("String"), node("Missing"), ident("calls")])]),
      ),
      node("Missing"),
    ],
  );
  const execute = {
    ...variable("const", "execute", callable),
    atoms: ["const", "server-export"],
    exported: true as const,
  };
  const index = buildDeclIndex([
    {
      path: "app/server.ts",
      module: node("Module", [], [state, execute]),
    },
  ]);

  expect(
    analyzeClosure({
      occurrence: {
        owner: { modulePath: "app/server.ts", localName: "execute" },
        occurrencePath: [2],
        role: "callable",
      },
      environment: {
        declIndex: index,
        isProjectedAmbientName: (name) => name === "String",
      },
      placement: "projected-runtime",
    }),
  ).toMatchObject({
    status: "admitted",
    disposition: "projected",
    authority: "server-module-permissive",
    dependencies: [
      expect.objectContaining({ reference: expect.objectContaining({ name: "calls" }) }),
    ],
    plan: { captures: [], refusals: [] },
  });
});

test("retained read occurrence keeps its read role and lexical dependency", () => {
  const app = node(
    "ComponentDecl",
    ["App"],
    [
      node("Missing"),
      node("Missing"),
      block(
        variable("const", "opaque", node("Call", [], [ident("makeOpaque"), node("Missing")])),
        event(arrow(ident("opaque"))),
      ),
      node("Missing"),
    ],
  );
  const index = buildDeclIndex([{ path: "app/main.tsx", module: node("Module", [], [app]) }]);

  const result = analyzeClosure({
    occurrence: {
      owner: { modulePath: "app/main.tsx", localName: "App" },
      occurrencePath: [2, 1, 0, 0, 0, 0, 2],
      role: "read",
    },
    environment: { declIndex: index },
    placement: "retained-source",
  });

  expect(result).toMatchObject({
    status: "admitted",
    disposition: "retained-compiled",
    occurrence: { role: "read" },
    dependencies: [
      {
        reference: { name: "opaque", occurrencePath: [] },
        resolution: {
          target: { kind: "lexical", localName: "opaque", occurrencePath: [2, 0, 0] },
        },
      },
    ],
  });
  expect(result).not.toHaveProperty("plan");
});

test("retained analysis resolves PropRead with a named props annotation", () => {
  const handler = arrow(node("PropRead", ["label"]));
  const card = node(
    "ComponentDecl",
    ["Card"],
    [
      node("ComponentPropsParam", ["props"], [typeAnnFrom("Props", node)]),
      node("Missing"),
      block(node("ExprStmt", [], [handler])),
      node("Missing"),
    ],
  );
  const index = buildDeclIndex([
    {
      path: "app/main.tsx",
      module: node("Module", [], [card]),
    },
  ]);

  expect(
    analyzeClosure({
      occurrence: {
        owner: { modulePath: "app/main.tsx", localName: "Card" },
        occurrencePath: [2, 0, 0],
        role: "callable",
      },
      environment: { declIndex: index },
      placement: "retained-source",
    }),
  ).toMatchObject({
    status: "admitted",
    disposition: "retained-compiled",
    dependencies: [
      {
        scope: "occurrence",
        reference: { kind: "prop-read", name: "label" },
        resolution: {
          status: "bound",
          layer: "component-params",
          origin: "param",
          target: {
            kind: "prop",
            component: { modulePath: "app/main.tsx", localName: "Card" },
            path: ["label"],
          },
          capture: { status: "allowed", kind: "prop" },
        },
      },
    ],
  });
});

test("retained analysis leaves object-form prop existence to installed types", () => {
  const handler = arrow(node("PropRead", ["labell"]));
  const card = node(
    "ComponentDecl",
    ["Card"],
    [
      node("ComponentPropsParam", ["props"], [typeAnnFrom("{ label: string }", node)]),
      node("Missing"),
      block(node("ExprStmt", [], [handler])),
      node("Missing"),
    ],
  );
  const index = buildDeclIndex([
    {
      path: "app/main.tsx",
      module: node("Module", [], [card]),
    },
  ]);

  expect(
    analyzeClosure({
      occurrence: {
        owner: { modulePath: "app/main.tsx", localName: "Card" },
        occurrencePath: [2, 0, 0],
        role: "callable",
      },
      environment: { declIndex: index },
      placement: "retained-source",
    }),
  ).toMatchObject({
    status: "admitted",
    disposition: "retained-compiled",
    dependencies: [
      {
        resolution: { target: { kind: "prop", path: ["labell"] } },
      },
    ],
  });
});

test("retained PropRead preserves destructured alias and callable shadow semantics", () => {
  const propHandler = arrow(node("PropRead", ["title"]));
  const shadowHandler = node(
    "Arrow",
    [],
    [
      node("ParamList", [], [node("Param", ["label"], [node("Missing"), node("Missing")])]),
      node("Missing"),
      ident("label"),
      node("Missing"),
    ],
  );
  const card = node(
    "ComponentDecl",
    ["Card"],
    [
      node("ComponentParams", ["title", "label"], [typeAnnFrom("{ title: string }", node)]),
      node("Missing"),
      block(node("ExprStmt", [], [propHandler]), node("ExprStmt", [], [shadowHandler])),
      node("Missing"),
    ],
  );
  const index = buildDeclIndex([
    {
      path: "app/main.tsx",
      module: node("Module", [], [card]),
    },
  ]);
  const occurrence = (occurrencePath: readonly number[]) => ({
    owner: { modulePath: "app/main.tsx", localName: "Card" },
    occurrencePath,
    role: "callable" as const,
  });

  expect(
    analyzeClosure({
      occurrence: occurrence([2, 0, 0]),
      environment: { declIndex: index },
      placement: "retained-source",
    }),
  ).toMatchObject({
    status: "admitted",
    dependencies: [
      {
        resolution: { target: { kind: "prop", path: ["title"] } },
      },
    ],
  });
  expect(
    analyzeClosure({
      occurrence: occurrence([2, 1, 0]),
      environment: { declIndex: index },
      placement: "retained-source",
    }),
  ).toMatchObject({ status: "admitted", dependencies: [] });
});

test("retained closure follows a local const-arrow helper transitively", () => {
  const helper = arrow(ident("opaque"));
  const handler = arrow(node("Call", [], [ident("helper"), node("Missing")]));
  const app = node(
    "ComponentDecl",
    ["App"],
    [
      node("Missing"),
      node("Missing"),
      block(
        variable("const", "opaque", node("Call", [], [ident("makeOpaque"), node("Missing")])),
        variable("const", "helper", helper),
        event(handler),
      ),
      node("Missing"),
    ],
  );
  const index = buildDeclIndex([{ path: "app/main.tsx", module: node("Module", [], [app]) }]);

  const result = analyzeClosure({
    occurrence: {
      owner: { modulePath: "app/main.tsx", localName: "App" },
      occurrencePath: [2, 2, 0, 0, 0, 0],
      role: "callable",
    },
    environment: { declIndex: index },
    placement: "retained-source",
  });

  expect(result).toMatchObject({ status: "admitted" });
  if (result.status !== "admitted") return;
  expect(result.dependencies).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        scope: "occurrence",
        reference: expect.objectContaining({ name: "helper" }),
      }),
      expect.objectContaining({
        scope: {
          helper: {
            owner: { modulePath: "app/main.tsx", localName: "App" },
            occurrencePath: [2, 1, 2],
          },
        },
        reference: expect.objectContaining({ name: "opaque" }),
        resolution: expect.objectContaining({
          target: expect.objectContaining({
            kind: "lexical",
            occurrencePath: [2, 0, 0],
          }),
        }),
      }),
    ]),
  );
  expect(result.reachedCallables).toEqual([
    {
      owner: { modulePath: "app/main.tsx", localName: "App" },
      occurrencePath: [2, 1, 2],
      role: "callable",
    },
  ]);
});

test("a forged occurrence path is a coded provenance refusal", () => {
  const app = node(
    "ComponentDecl",
    ["App"],
    [node("Missing"), node("Missing"), block(node("Return")), node("Missing")],
  );
  const index = buildDeclIndex([{ path: "app/main.tsx", module: node("Module", [], [app]) }]);

  expect(
    analyzeClosure({
      occurrence: {
        owner: { modulePath: "app/main.tsx", localName: "App" },
        occurrencePath: [2, 99],
        role: "read",
      },
      environment: { declIndex: index },
      placement: "retained-source",
    }),
  ).toMatchObject({
    status: "refused",
    diagnostic: {
      code: "KST_INLINE_HANDLER_ID_MISMATCH",
      fault: "system",
      reason: "provenance-mismatch",
      repair: { id: "report-system-fault" },
    },
  });
});

test("an array-pattern declaration has one canonical occurrence owner", () => {
  const declaration = node(
    "VarDecl",
    ["const"],
    [
      node("ArrayPattern", [], [ident("first"), ident("second")]),
      node("Missing"),
      arrow(ident("external")),
    ],
  );
  const index = buildDeclIndex([
    {
      path: "app/main.tsx",
      module: node("Module", [], [declaration]),
    },
  ]);

  const analyze = (localName: string) =>
    analyzeClosure({
      occurrence: {
        owner: { modulePath: "app/main.tsx", localName },
        occurrencePath: [2],
        role: "callable",
      },
      environment: {
        declIndex: index,
        isResolvedImportLocal: (name) => name === "external",
      },
      placement: "retained-source",
    });

  expect(analyze("first")).toMatchObject({ status: "admitted" });
  expect(analyze("second")).toMatchObject({
    status: "refused",
    diagnostic: { fault: "system", reason: "provenance-mismatch" },
  });
});

test("an object-pattern declaration has one canonical occurrence owner", () => {
  const declaration = node(
    "VarDecl",
    ["const"],
    [
      node(
        "ObjectPattern",
        [],
        [
          node("PatternProp", ["a"], [ident("first"), node("Missing")]),
          node("PatternProp", ["b"], [ident("second"), node("Missing")]),
        ],
      ),
      node("Missing"),
      arrow(ident("external")),
    ],
  );
  const index = buildDeclIndex([
    {
      path: "app/main.tsx",
      module: node("Module", [], [declaration]),
    },
  ]);

  const analyze = (localName: string) =>
    analyzeClosure({
      occurrence: {
        owner: { modulePath: "app/main.tsx", localName },
        occurrencePath: [2],
        role: "callable",
      },
      environment: {
        declIndex: index,
        isResolvedImportLocal: (name) => name === "external",
      },
      placement: "retained-source",
    });

  expect(analyze("first")).toMatchObject({ status: "admitted" });
  expect(analyze("second")).toMatchObject({
    status: "refused",
    diagnostic: { fault: "system", reason: "provenance-mismatch" },
  });
});

test("equal-content occurrences in distinct declarations keep distinct owners", () => {
  const first = variable("const", "first", arrow(ident("external")));
  const second = variable("const", "second", arrow(ident("external")));
  const index = buildDeclIndex([
    {
      path: "app/main.tsx",
      module: node("Module", [], [first, second]),
    },
  ]);
  const occurrence = (localName: string) => ({
    owner: { modulePath: "app/main.tsx", localName },
    occurrencePath: [2],
    role: "callable" as const,
  });
  const environment = {
    declIndex: index,
    isResolvedImportLocal: (name: string) => name === "external",
  };

  expect(
    analyzeClosure({
      occurrence: occurrence("first"),
      environment,
      placement: "retained-source",
    }),
  ).toMatchObject({ status: "admitted" });
  expect(
    analyzeClosure({
      occurrence: occurrence("second"),
      environment,
      placement: "retained-source",
    }),
  ).toMatchObject({ status: "admitted" });
  expect(canonicalClosureOccurrenceKey(occurrence("first"))).not.toBe(
    canonicalClosureOccurrenceKey(occurrence("second")),
  );
});

test("a forged callable role is a coded provenance refusal", () => {
  const app = node(
    "ComponentDecl",
    ["App"],
    [
      node("Missing"),
      node("Missing"),
      block(node("ExprStmt", [], [node("NumLit", ["1"])])),
      node("Missing"),
    ],
  );
  const index = buildDeclIndex([{ path: "app/main.tsx", module: node("Module", [], [app]) }]);

  expect(
    analyzeClosure({
      occurrence: {
        owner: { modulePath: "app/main.tsx", localName: "App" },
        occurrencePath: [2, 0, 0],
        role: "callable",
      },
      environment: { declIndex: index },
      placement: "retained-source",
    }),
  ).toMatchObject({
    status: "refused",
    diagnostic: {
      code: "KST_INLINE_HANDLER_ID_MISMATCH",
      fault: "system",
      reason: "provenance-mismatch",
    },
  });
});

test("compiled-client ownership retains an Errored fallback callback", () => {
  const fallback = arrow(ident("external"));
  const app = node(
    "ComponentDecl",
    ["App"],
    [
      node("Missing"),
      node("Missing"),
      block(
        node(
          "Return",
          [],
          [
            node(
              "Element",
              ["Errored"],
              [
                node("AttrList", [], [node("Attr", ["fallback"], [fallback])]),
                node("Missing"),
                node("Missing"),
              ],
            ),
          ],
        ),
      ),
      node("Missing"),
    ],
  );
  const index = buildDeclIndex([
    {
      path: "app/main.tsx",
      module: node("Module", [], [app]),
    },
  ]);

  expect(
    analyzeClosure({
      occurrence: {
        owner: { modulePath: "app/main.tsx", localName: "App" },
        occurrencePath: [2, 0, 0, 0, 0, 0],
        role: "callable",
      },
      environment: {
        declIndex: index,
        isResolvedImportLocal: (name) => name === "external",
      },
      placement: "retained-source",
    }),
  ).toMatchObject({
    status: "admitted",
    disposition: "retained-compiled",
  });
});

test("named and factory Errored fallbacks authenticate as retained callbacks", () => {
  const app = node(
    "ComponentDecl",
    ["App"],
    [
      node("Missing"),
      node("Missing"),
      block(
        variable("const", "namedFallback", arrow(ident("external"))),
        node(
          "Return",
          [],
          [
            node(
              "Element",
              ["Errored"],
              [
                node("AttrList", [], [node("Attr", ["fallback"], [ident("namedFallback")])]),
                node("Missing"),
                node("Missing"),
              ],
            ),
          ],
        ),
        node(
          "Return",
          [],
          [
            node(
              "Element",
              ["Errored"],
              [
                node(
                  "AttrList",
                  [],
                  [
                    node(
                      "Attr",
                      ["fallback"],
                      [node("Call", [], [ident("makeFallback"), node("Missing")])],
                    ),
                  ],
                ),
                node("Missing"),
                node("Missing"),
              ],
            ),
          ],
        ),
      ),
      node("Missing"),
    ],
  );
  const index = buildDeclIndex([
    {
      path: "app/main.tsx",
      module: node("Module", [], [app]),
    },
  ]);
  const environment = {
    declIndex: index,
    isResolvedImportLocal: (name: string) => name === "external" || name === "makeFallback",
  };

  expect(
    analyzeClosure({
      occurrence: {
        owner: { modulePath: "app/main.tsx", localName: "App" },
        occurrencePath: [2, 1, 0, 0, 0, 0],
        role: "read",
      },
      environment,
      placement: "retained-source",
    }),
  ).toMatchObject({ status: "admitted", disposition: "retained-compiled" });
  expect(
    analyzeClosure({
      occurrence: {
        owner: { modulePath: "app/main.tsx", localName: "App" },
        occurrencePath: [2, 2, 0, 0, 0, 0],
        role: "read",
      },
      environment,
      placement: "retained-source",
    }),
  ).toMatchObject({ status: "admitted", disposition: "retained-compiled" });
  expect(
    analyzeClosure({
      occurrence: {
        owner: { modulePath: "app/main.tsx", localName: "App" },
        occurrencePath: [2, 2, 0, 0, 0, 0],
        role: "callable",
      },
      environment,
      placement: "retained-source",
    }),
  ).toMatchObject({
    status: "refused",
    diagnostic: { fault: "system", reason: "provenance-mismatch" },
  });
});

test("caller-supplied projected placement cannot demote a compiled-client callable", () => {
  const app = node(
    "ComponentDecl",
    ["App"],
    [
      node("Missing"),
      node("Missing"),
      block(node("ExprStmt", [], [arrow(ident("external"))])),
      node("Missing"),
    ],
  );
  const index = buildDeclIndex([
    {
      path: "app/main.tsx",
      module: node("Module", [], [app]),
    },
  ]);

  expect(
    analyzeClosure({
      occurrence: {
        owner: { modulePath: "app/main.tsx", localName: "App" },
        occurrencePath: [2, 0, 0],
        role: "callable",
      },
      environment: {
        declIndex: index,
        isResolvedImportLocal: (name) => name === "external",
      },
      placement: "projected-runtime",
    }),
  ).toMatchObject({
    status: "refused",
    diagnostic: { fault: "system", reason: "provenance-mismatch" },
  });
});

test("a caller cannot relabel a non-closure read as retained source", () => {
  const app = node(
    "ComponentDecl",
    ["App"],
    [
      node("Missing"),
      node("Missing"),
      block(node("ExprStmt", [], [node("NumLit", ["1"])])),
      node("Missing"),
    ],
  );
  const index = buildDeclIndex([{ path: "app/main.tsx", module: node("Module", [], [app]) }]);

  expect(
    analyzeClosure({
      occurrence: {
        owner: { modulePath: "app/main.tsx", localName: "App" },
        occurrencePath: [2, 0, 0],
        role: "read",
      },
      environment: { declIndex: index },
      placement: "retained-source",
    }),
  ).toMatchObject({
    status: "refused",
    diagnostic: {
      code: "KST_INLINE_HANDLER_ID_MISMATCH",
      fault: "system",
      reason: "provenance-mismatch",
    },
  });
});

test("canonical JSX read slots authenticate closed retained expressions", () => {
  const app = node(
    "ComponentDecl",
    ["App"],
    [
      node("Missing"),
      node("Missing"),
      block(
        node(
          "Return",
          [],
          [
            node(
              "Element",
              ["Text"],
              [
                node("AttrList", [], [node("Attr", ["className"], [closedLocalRead()])]),
                node("Missing"),
                node("Missing"),
                closedLocalRead(),
              ],
            ),
          ],
        ),
      ),
      node("Missing"),
    ],
  );
  const index = buildDeclIndex([
    {
      path: "app/main.tsx",
      module: node("Module", [], [app]),
    },
  ]);

  for (const occurrencePath of [
    [2, 0, 0, 0, 0, 0],
    [2, 0, 0, 3],
  ]) {
    expect(
      analyzeClosure({
        occurrence: {
          owner: { modulePath: "app/main.tsx", localName: "App" },
          occurrencePath,
          role: "read",
        },
        environment: { declIndex: index },
        placement: "retained-source",
      }),
    ).toMatchObject({
      status: "admitted",
      disposition: "retained-compiled",
      dependencies: [],
    });
  }
});

test("a closed expression outside a canonical read slot cannot be relabeled", () => {
  const app = node(
    "ComponentDecl",
    ["App"],
    [
      node("Missing"),
      node("Missing"),
      block(node("ExprStmt", [], [closedLocalRead()])),
      node("Missing"),
    ],
  );
  const index = buildDeclIndex([
    {
      path: "app/main.tsx",
      module: node("Module", [], [app]),
    },
  ]);

  expect(
    analyzeClosure({
      occurrence: {
        owner: { modulePath: "app/main.tsx", localName: "App" },
        occurrencePath: [2, 0, 0],
        role: "read",
      },
      environment: { declIndex: index },
      placement: "retained-source",
    }),
  ).toMatchObject({
    status: "refused",
    diagnostic: {
      code: "KST_INLINE_HANDLER_ID_MISMATCH",
      fault: "system",
      reason: "provenance-mismatch",
    },
  });
});

test("a nested injected-only declaration stops inherited retained placement", () => {
  const nested = node(
    "InlineServerCallableDecl",
    ["load"],
    [
      node("ParamList"),
      node("Missing"),
      block(node("Return", [], [arrow(node("NumLit", ["1"]))])),
      node("Missing"),
    ],
  );
  const app = node(
    "ComponentDecl",
    ["App"],
    [node("Missing"), node("Missing"), block(nested), node("Missing")],
  );
  const index = buildDeclIndex([{ path: "app/main.tsx", module: node("Module", [], [app]) }]);

  expect(
    analyzeClosure({
      occurrence: {
        owner: { modulePath: "app/main.tsx", localName: "App" },
        occurrencePath: [2, 0, 2, 0, 0],
        role: "callable",
      },
      environment: { declIndex: index },
      placement: "retained-source",
    }),
  ).toMatchObject({
    status: "refused",
    diagnostic: {
      code: "KST_INLINE_HANDLER_ID_MISMATCH",
      reason: "provenance-mismatch",
    },
  });
});

test("a nested server-function carrier keeps the server owner's authority", () => {
  const nested = node(
    "InlineServerCallableDecl",
    ["scoped"],
    [
      node("ParamList"),
      node("Missing"),
      block(node("Return", [], [arrow(node("NumLit", ["1"]))])),
      node("Missing"),
    ],
  );
  const server = node(
    "FuncDecl",
    ["load", "server"],
    [node("ParamList"), node("Missing"), block(nested), node("Missing")],
  );
  const index = buildDeclIndex([{ path: "app/server.ts", module: node("Module", [], [server]) }]);

  expect(
    analyzeClosure({
      occurrence: {
        owner: { modulePath: "app/server.ts", localName: "load" },
        occurrencePath: [2, 0, 2, 0, 0],
        role: "callable",
      },
      environment: { declIndex: index },
      placement: "projected-runtime",
    }),
  ).toMatchObject({
    status: "admitted",
    disposition: "projected",
    authority: "server-module-permissive",
    plan: { refusals: [] },
  });
});

test("a class method is a callable occurrence of its class, resolving free names at module scope", () => {
  const method = (body: DeclNode): DeclNode =>
    node(
      "ClassMethod",
      ["increment", "method"],
      [
        node(
          "FunctionExpr",
          ["ordinary"],
          [node("ParamList"), node("Missing"), body, node("Missing")],
        ),
      ],
    );
  const helper = variable("const", "step", node("NumLit", ["1"]));
  const counter = (read: string): DeclNode =>
    node(
      "ClassDecl",
      ["Counter"],
      [
        node("Missing"),
        node("Missing"),
        node("Missing"),
        node("Missing"),
        method(block(node("Return", [], [ident(read)]))),
      ],
    );
  const analyze = (read: string) =>
    analyzeClosure({
      occurrence: {
        owner: { modulePath: "app/counter.ts", localName: "Counter" },
        occurrencePath: [4, 0],
        role: "callable",
      },
      environment: {
        declIndex: buildDeclIndex([
          { path: "app/counter.ts", module: node("Module", [], [counter(read), helper]) },
        ]),
      },
      // A class's members are ordinary client module code.
      placement: "retained-source",
    });
  expect(analyze("step")).toMatchObject({
    status: "admitted",
    disposition: "retained-compiled",
    dependencies: [
      {
        reference: { name: "step" },
        resolution: {
          status: "bound",
          target: { modulePath: "app/counter.ts", localName: "step" },
        },
      },
    ],
  });
  expect(analyze("Counter")).toMatchObject({
    status: "admitted",
    dependencies: [{ resolution: { status: "bound", target: { localName: "Counter" } } }],
    reachedCallables: [],
  });
  expect(analyze("missing")).toMatchObject(refusedRead("missing"));
});
