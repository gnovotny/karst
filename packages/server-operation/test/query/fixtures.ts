import {
  createQueryRuntime,
  queryVersionId,
  type QueryBinding,
  type QueryContract,
  type QueryRuntime,
  type QueryScopeId,
  type SanitizedQueryFault,
} from "../../src/query/index";
import { createFakeQueryHost, type FakeQueryHost } from "../../src/query/testing/query-host";

export interface Todo {
  readonly id: string;
  readonly title: string;
  readonly rank: number;
}

export const TODOS_CONTRACT: QueryContract<
  readonly [Readonly<Record<string, string>>],
  readonly Todo[]
> = Object.freeze({
  versionId: queryVersionId("todos.list.v1"),
  arguments: Object.freeze({
    elements: Object.freeze([
      Object.freeze({
        kind: "object" as const,
        fields: Object.freeze({
          filter: Object.freeze({ kind: "string" as const }),
          owner: Object.freeze({ kind: "string" as const }),
        }),
      }),
    ]),
  }),
  result: Object.freeze({
    kind: "array" as const,
    element: Object.freeze({
      kind: "object" as const,
      fields: Object.freeze({
        id: Object.freeze({ kind: "string" as const }),
        title: Object.freeze({ kind: "string" as const }),
        rank: Object.freeze({ kind: "number" as const }),
      }),
    }),
  }),
});

export const STRING_LIST_CONTRACT: QueryContract<readonly [string], readonly string[]> =
  Object.freeze({
    versionId: queryVersionId("strings.list.v1"),
    arguments: Object.freeze({
      elements: Object.freeze([{ kind: "string" as const }]),
    }),
    result: Object.freeze({
      kind: "array" as const,
      element: Object.freeze({ kind: "string" as const }),
    }),
  });

export interface TestRuntime {
  readonly host: FakeQueryHost;
  readonly runtime: QueryRuntime;
  readonly scope: QueryScopeId;
  readonly faults: SanitizedQueryFault[];
}

export function setupRuntime(): TestRuntime {
  const host = createFakeQueryHost();
  const faults: SanitizedQueryFault[] = [];
  const runtime = createQueryRuntime({
    producer: host.producer,
    onFault: (fault) => faults.push(fault),
  });
  return {
    host,
    runtime,
    scope: host.mintScope("default"),
    faults,
  };
}

export function openBinding<Result = unknown>(
  runtime: QueryRuntime,
  owner = "owner",
  occurrence = "read",
): QueryBinding<Result> {
  const opened = runtime.openBinding<Result>({ owner, occurrence });
  if (!opened.ok) throw new Error("fixture binding failed to open");
  return opened.binding;
}

export function publishSnapshot(test: TestRuntime, generation: number, value: unknown): void {
  const record = test.host.producer.record(generation);
  if (record === undefined) throw new Error("missing producer generation");
  record.sink.publish({
    type: "snapshot",
    generation,
    authority: "server-committed",
    completeness: "complete",
    value,
  });
}
