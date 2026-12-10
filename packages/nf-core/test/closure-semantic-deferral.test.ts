import { expect, test } from "vitest";

import {
  analyzeClosure,
  buildDeclIndex,
  type DeclNode,
  type RetainedSourceReferenceFact,
  type NormKind,
} from "../src/index";

const node = (
  kind: NormKind,
  atoms: readonly string[] = [],
  children: readonly DeclNode[] = [],
): DeclNode => ({ kind, atoms, children });

const callable = (name: string, reference: string, tier?: "server"): DeclNode =>
  node(
    "FuncDecl",
    [name, ...(tier === undefined ? [] : [tier])],
    [
      node("ParamList"),
      node("Missing"),
      node("Block", [], [node("Return", [], [node("Ident", [reference])])]),
    ],
  );

const analyze = (
  reference: string,
  options: {
    readonly tier?: "server";
    readonly retainedSourceReferenceDisposition?: (
      fact: RetainedSourceReferenceFact,
    ) => "external-import" | "semantic-owner" | undefined;
  } = {},
) => {
  const declaration = callable("read", reference, options.tier);
  const modulePath = options.tier === undefined ? "app/main.tsx" : "app/server.ts";
  const index = buildDeclIndex([
    {
      path: modulePath,
      module: node("Module", [], [declaration]),
    },
  ]);
  return analyzeClosure({
    occurrence: {
      owner: { modulePath, localName: "read" },
      occurrencePath: [],
      role: "callable",
    },
    environment: {
      declIndex: index,
      ...(options.retainedSourceReferenceDisposition === undefined
        ? {}
        : {
            retainedSourceReferenceDisposition: options.retainedSourceReferenceDisposition,
          }),
    },
    placement: options.tier === undefined ? "retained-source" : "projected-runtime",
  });
};

test.each(["self", "fetch"])(
  "the shared open-client ambient predicate admits browser root %s",
  (name) => {
    expect(analyze(name)).toMatchObject({
      status: "admitted",
      disposition: "retained-compiled",
      deferredSemanticReferences: [],
    });
  },
);

test("an exact source semantic-owner fact defers the data-layer head", () => {
  const facts: RetainedSourceReferenceFact[] = [];
  expect(
    analyze("entity", {
      retainedSourceReferenceDisposition: (fact) => {
        facts.push(fact);
        return fact.modulePath === "app/main.tsx" && fact.reference.name === "entity"
          ? "semantic-owner"
          : undefined;
      },
    }),
  ).toMatchObject({
    status: "admitted",
    disposition: "retained-compiled",
    deferredSemanticReferences: [{ name: "entity" }],
  });
  expect(facts).toMatchObject([
    {
      modulePath: "app/main.tsx",
      scope: "occurrence",
      reference: { name: "entity" },
    },
  ]);
});

test("an exact syntactic-import fact retains an external dependency", () => {
  expect(
    analyze("beforeSettlement", {
      retainedSourceReferenceDisposition: (fact) =>
        fact.modulePath === "app/main.tsx" && fact.reference.name === "beforeSettlement"
          ? "external-import"
          : undefined,
    }),
  ).toMatchObject({
    status: "admitted",
    dependencies: [
      {
        scope: "occurrence",
        reference: { name: "beforeSettlement" },
        resolution: {
          status: "bound",
          layer: "module-import",
          origin: "import",
        },
      },
    ],
    deferredSemanticReferences: [],
  });
});

test("transitive helper references use the helper owner's module facts", () => {
  const root = callable("read", "helper");
  const helper = { ...callable("helper", "beforeSettlement"), exported: true as const };
  const index = buildDeclIndex([
    {
      path: "app/main.ts",
      module: node("Module", [], [root]),
      imports: [{ local: "helper", imported: "helper", specifier: "./helper" }],
    },
    {
      path: "app/helper.ts",
      module: node("Module", [], [helper]),
    },
  ]);
  const observedModules: string[] = [];
  const result = analyzeClosure({
    occurrence: {
      owner: { modulePath: "app/main.ts", localName: "read" },
      occurrencePath: [],
      role: "callable",
    },
    environment: {
      declIndex: index,
      retainedSourceReferenceDisposition: (fact) => {
        if (fact.reference.name !== "beforeSettlement") return undefined;
        observedModules.push(fact.modulePath);
        return fact.modulePath === "app/helper.ts" ? "external-import" : undefined;
      },
    },
    placement: "retained-source",
  });

  expect(result.status).toBe("admitted");
  if (result.status !== "admitted") throw new Error("expected admitted closure");
  const dependency = result.dependencies.find(
    (candidate) => candidate.reference.name === "beforeSettlement",
  );
  expect(dependency).toMatchObject({
    scope: { helper: { owner: { modulePath: "app/helper.ts", localName: "helper" } } },
    reference: { name: "beforeSettlement" },
    resolution: { layer: "module-import", origin: "import" },
  });
  expect(observedModules).toEqual(["app/helper.ts"]);
});

test("an arbitrary retained-source name stays a strict unresolved refusal", () => {
  expect(analyze("outside")).toMatchObject({
    status: "refused",
    diagnostic: {
      code: "KST_INLINE_HANDLER_INVALID",
      reason: "unresolved-ref",
      name: "outside",
    },
  });
});

test("a source fact cannot weaken a projected executor", () => {
  expect(
    analyze("outside", {
      tier: "server",
      retainedSourceReferenceDisposition: () => "semantic-owner",
    }),
  ).toMatchObject({
    status: "refused",
    diagnostic: {
      code: "KST_INLINE_HANDLER_INVALID",
      reason: "unresolved-ref",
      name: "outside",
    },
  });
});
