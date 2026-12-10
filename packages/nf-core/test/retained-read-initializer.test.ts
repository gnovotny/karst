import { expect, test } from "vitest";
import { analyzeClosure, buildDeclIndex, type DeclNode, type NormKind } from "../src/index";

const node = (kind: NormKind, atoms: string[] = [], children: DeclNode[] = []): DeclNode => ({
  kind,
  atoms,
  children,
});

test("a closed callback array has an authenticated declaration initializer read slot", () => {
  const columns = node(
    "VarDecl",
    ["const"],
    [
      node("Ident", ["columns"]),
      node("Missing"),
      node(
        "ArrayLit",
        [],
        [
          node(
            "ObjectLit",
            [],
            [node("Arrow", [], [node("ParamList"), node("Missing"), node("StrLit", ["cell"])])],
          ),
        ],
      ),
    ],
  );
  const index = buildDeclIndex([
    {
      path: "app/Projects.tsx",
      module: node("Module", [], [columns]),
    },
  ]);
  expect(
    analyzeClosure({
      occurrence: {
        owner: { modulePath: "app/Projects.tsx", localName: "columns" },
        occurrencePath: [2],
        role: "read",
      },
      environment: { declIndex: index },
      placement: "retained-source",
    }),
  ).toMatchObject({ status: "admitted", disposition: "retained-compiled" });
});
