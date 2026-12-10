import { CANONICAL_DIGEST_HEX_LENGTH } from "@karst/crypto";
/**
 * Force the canonical identity owner's codec onto its `ok:false` arm for both
 * native operation and query versions. Source admission cannot produce these
 * values, so the proof invokes the production version-owner wrappers directly.
 */
import { describe, expect, it } from "vitest";

const { deriveProject } = await import("../src/project-derive");
const { queryVersion } = await import("../src/native-router-query-census");
const { PublishError } = await import("../src/publish-error");
const { serverOperationVersion } = await import("../src/server-operation-derive");

const PINS = { programId: "program:todo", activationId: "activation:1" } as const;
const UNENCODABLE_CONTRACT = Symbol("unencodable") as never;
const TODO_RESULT =
  "Promise<readonly { id: string; createdAt: number | null; done: boolean | null }[]>";

const OPERATION_SOURCE = `export async function echo(value: string): Promise<string> {
  "use server";
  return value;
}
export function Card(props: {}) {
  void echo("probe");
  return <div>x</div>;
}
`;
const QUERY_SOURCE = `import { query } from "@solidjs/router";
import { collection, find } from "karst/db";
export const Todo = collection("todo", { createdAt: { type: "number" }, done: { type: "boolean" } });
export async function listOpenTodos(done: boolean): ${TODO_RESULT} {
  "use server";
  return find({ collection: "todo", sort: ["createdAt", "id"] });
}
export const openTodos = query(listOpenTodos, "open-todos");
export function TodoList(props: {}) {
  const todos = openTodos(false);
  return <div>x</div>;
}
`;

async function derive(source: string): Promise<unknown> {
  return deriveProject([{ path: "app/main.tsx", source }], {
    routing: undefined,
    artifactPins: PINS,
  });
}

describe("artifact derivation — the codec failure arm refuses the whole derivation", () => {
  it("derives both halves cleanly while the seam is honest (control)", async () => {
    const project = (await derive(`${OPERATION_SOURCE}${QUERY_SOURCE}`)) as {
      serverOperations: readonly { readonly operationVersion: string }[];
    };
    expect(project.serverOperations).toHaveLength(2);
    expect(project.serverOperations[0]!.operationVersion).toMatch(
      new RegExp(`^b3:[0-9a-f]{${CANONICAL_DIGEST_HEX_LENGTH}}$`),
    );
  });

  it("refuses the operation half when a contract field will not encode", async () => {
    const deriveVersion = serverOperationVersion(
      {
        declarationId: "declaration:unencodable-operation",
        transport: {
          args: UNENCODABLE_CONTRACT,
          result: { kind: "string" },
        },
        effects: { direct: [], transitive: [] },
        reachableDeclarationIds: [],
      },
      PINS,
    );

    await expect(deriveVersion).rejects.toThrow(PublishError);
    await expect(deriveVersion).rejects.toThrow(
      /operation arguments contract.*not encodable by the canonical contract codec/,
    );
  });

  it("refuses the query half when a contract field will not encode", async () => {
    const deriveVersion = queryVersion(
      {
        transport: {
          args: { kind: "string" },
          result: UNENCODABLE_CONTRACT,
        },
      },
      "operation-version:1",
      PINS,
      "router-key:1",
    );

    await expect(deriveVersion).rejects.toThrow(PublishError);
    await expect(deriveVersion).rejects.toThrow(
      /query result contract.*not encodable by the canonical contract codec/,
    );
  });
});
