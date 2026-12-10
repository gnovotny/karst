/**
 * An operation row names no carrier or module version: its version is its `operationVersion`. On
 * the live edit path the host admits the issuer's successor without re-deriving a row, so the warm
 * derivation is what keeps a row fresh: a row must change whenever what its route reads changes,
 * and stay the same object, with the same bytes, when an edit touches only what it does not read.
 */
import { describe, expect, test } from "vitest";
import { nativeFactsViewV1 } from "@karst/nf-transform";
import { buildDeclIndex, NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";
import { canonicalAcceptedServerArtifactPieceJson } from "@karst/app-host/publication";

import { deriveColdSemanticProject } from "../src/project-derive.js";
import { deriveServerOperations } from "../src/server-operation-derive.js";
import { planNativeServerReferences } from "../src/native-server-references.js";
import { createServerAnalysisRetentionV1 } from "../src/server-analysis-retention.js";
import { serverAnalysisModuleKeysV1 } from "../src/project-owner-provider.js";

interface Edit {
  readonly limit: string;
  readonly helper: string;
  readonly spare: string;
  readonly signature: string;
  readonly body: string;
  readonly directive: string;
  readonly label: string;
  readonly inline: string;
  readonly shout: string;
  readonly quiet: string;
}

const BASE: Edit = {
  limit: "const LIMIT = 10;",
  helper: "return n + LIMIT;",
  spare: "function spare() { return 1; }",
  signature: "save(n: number): Promise<string>",
  body: "return shout(String(helper(n)));",
  directive: "",
  label: "Save",
  inline: "return id;",
  shout: 'return s + "!";',
  quiet: "return s;",
};

function files(edit: Edit) {
  const name = edit.signature.slice(0, edit.signature.indexOf("("));
  return [
    {
      path: "app/main.tsx",
      source: [
        'import { shout } from "./lib";',
        edit.limit,
        `function helper(n: number) { ${edit.helper} }`,
        edit.spare,
        `export async function ${edit.signature} { "use server"; ${edit.directive}${edit.body} }`,
        "export function App() {",
        `  return <button onClick={async () => { await ${name}(1); await (async (id: number) => { "use server"; ${edit.inline} })(2); }}>${edit.label}</button>;`,
        "}",
        "",
      ].join("\n"),
    },
    {
      path: "app/lib.ts",
      source: [
        `export function shout(s: string) { ${edit.shout} }`,
        `export function quiet(s: string) { ${edit.quiet} }`,
        "",
      ].join("\n"),
    },
  ];
}

const pins = { programId: "program:row-version", activationId: "activation:row-version" };
type Derived = Awaited<ReturnType<typeof deriveColdSemanticProject>>;
type Frame = NonNullable<Parameters<typeof deriveServerOperations>[4]>;

async function derive(edit: Edit, frameOf?: (derived: Derived) => Frame) {
  const derived = await deriveColdSemanticProject(files(edit), {
    catalogRecords: NO_CATALOG_RECORDS_V1,
  });
  const declarations = buildDeclIndex(
    derived.files.map((file) => ({
      path: file.path,
      module: file.module.nf,
      imports: file.imports,
    })),
  );
  const frame = frameOf?.(derived);
  const derivation = await deriveServerOperations(
    derived,
    declarations,
    pins,
    planNativeServerReferences(nativeFactsViewV1(derived), derived),
    frame,
    undefined,
    true,
  );
  frame?.finish(derived.files.map((file) => file.path));
  return { derived, rows: derivation.serverOperations };
}

/** Each row by its meaning: the named route by name, the inline one by its owner and ordinal. */
function byMeaning(rows: Awaited<ReturnType<typeof derive>>["rows"]) {
  return new Map(rows.map((row) => [row.contract.meaning, row] as const));
}

describe("operation row version", () => {
  test("a warm row equals the cold one, and changes exactly when what its route reads changes", async () => {
    const retention = createServerAnalysisRetentionV1();
    let previous: Derived | undefined;
    const warm = (edit: Edit) =>
      derive(edit, (derived) => {
        const frame = retention.frame({
          modules: serverAnalysisModuleKeysV1(derived.files),
          affected: new Set(
            derived.files
              .filter(
                (file) =>
                  previous?.files.find((row) => row.path === file.path)?.module.nf.id !==
                  file.module.nf.id,
              )
              .map((file) => file.path),
          ),
          context: "context",
        });
        previous = derived;
        return frame;
      });
    // [step, edit, meanings of the rows that change]; every other row keeps its bytes.
    const steps: readonly (readonly [string, (edit: Edit) => Edit, readonly string[]])[] = [
      [
        "an unreached sibling's body",
        (edit) => ({ ...edit, spare: "function spare() { return 2; }" }),
        [],
      ],
      ["App's text", (edit) => ({ ...edit, label: "Store" }), []],
      [
        "an unreached declaration in another module",
        (edit) => ({ ...edit, quiet: "return s + s;" }),
        [],
      ],
      [
        "the handler body",
        (edit) => ({ ...edit, body: "return shout(String(helper(n + 1)));" }),
        ["save"],
      ],
      ["a reached declaration", (edit) => ({ ...edit, helper: "return n * LIMIT;" }), ["save"]],
      [
        "a module value the route reads",
        (edit) => ({ ...edit, limit: "const LIMIT = 20;" }),
        ["save"],
      ],
      [
        "a reached declaration in another module",
        (edit) => ({ ...edit, shout: 'return s + "?";' }),
        ["save"],
      ],
      [
        "the transport",
        (edit) => ({ ...edit, signature: "save(n: number): Promise<string | null>" }),
        ["save"],
      ],
      ["the commit mode", (edit) => ({ ...edit, directive: '"use autocommit"; ' }), ["save"]],
      ["the inline route's body", (edit) => ({ ...edit, inline: "return id + 1;" }), ["App#0"]],
    ];
    let edit = BASE;
    let before = byMeaning((await warm(edit)).rows);
    expect([...before.keys()].sort()).toEqual(["App#0", "save"]);
    for (const [name, change, changed] of steps) {
      edit = change(edit);
      const now = await warm(edit);
      const cold = await derive(edit);
      expect({ name, rows: now.rows }).toEqual({ name, rows: cold.rows });
      const after = byMeaning(now.rows);
      for (const [meaning, row] of after) {
        const prior = before.get(meaning)!;
        const bytes = canonicalAcceptedServerArtifactPieceJson(row);
        const priorBytes = canonicalAcceptedServerArtifactPieceJson(prior);
        if (changed.includes(meaning)) {
          expect({ name, meaning, same: bytes === priorBytes }).toEqual({
            name,
            meaning,
            same: false,
          });
        } else {
          // Equal bytes; and where the edit is one no route's analysis reads, the same object,
          // so its encoding piece is reused without encoding it again.
          expect({ name, meaning, bytes }).toEqual({ name, meaning, bytes: priorBytes });
          if (changed.length === 0) expect(row, `${name}: ${meaning}`).toBe(prior);
        }
      }
      before = after;
    }

    // The meaning: a renamed route is another callable, and its row is derived for it.
    edit = { ...edit, signature: "store(n: number): Promise<string | null>" };
    const renamed = await warm(edit);
    expect(renamed.rows).toEqual((await derive(edit)).rows);
    const store = byMeaning(renamed.rows).get("store")!;
    expect(store.callableId).toBe("app/main.tsx#store");
    expect(store.declarationId).not.toBe(before.get("save")!.declarationId);
  });
});
