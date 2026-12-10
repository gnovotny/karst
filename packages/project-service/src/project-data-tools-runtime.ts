/**
 * The data tools' host port: reads, `data_schema` and `data_create` against the saved revision the
 * active runtime serves. Each call holds the active-application fence for its whole run, resolves
 * the collection in the published artifact's entities, never in a draft, and answers with the
 * `data-tools-contract.ts` builders.
 */
import {
  createProjectServiceRowsBinding,
  insertProjectServiceRows,
  ProjectRowsCommitUnproved,
  projectRowsRefusal,
  readProjectServiceRows,
  type DatabasePort,
  type ProjectServiceRowsBinding,
} from "@karst/app-host/project-database";
import {
  dataAggregateResultV1,
  dataCountResultV1,
  dataCreatedResultV1,
  dataCreateRefusedResultV1,
  dataCreateUncertainResultV1,
  dataDistinctResultV1,
  dataFindResultV1,
  dataSchemaCollectionsResultV1,
  dataSchemaFieldsResultV1,
  dataToolFenceRefusedResultV1,
  dataUnknownCollectionMessageV1,
  relationNameAsStoredKeyNoticeV1,
  type DataAggregateResultV1,
  type DataRelationKeyV1,
  type DataDistinctResultV1,
  type DataFieldTypeV1,
  type DataFindResultV1,
  type DataJsonV1,
  type DataSchemaFieldV1,
  type DataSchemaResultV1,
  type DataToolRefusedResultV1,
} from "@karst/authoring-surface/data-tools-contract";
import {
  codedDiagnosticFrom,
  serveRegisteredDiagnosticV1,
} from "@karst/authoring-surface/final-authoring-surface";
import type { ProtocolHost } from "@karst/authoring-surface/final-protocol-host";

import { createRowsByStoredKey } from "./data-relation-keys.js";
import { acceptedServerArtifactFromPublication } from "./production-host-activation.js";
import {
  ActiveApplicationRefusal,
  withActiveApplication,
  type ActiveApplication,
  type ActiveApplicationFenceInput,
} from "./project-database-cleanup-runtime.js";

/** Every data tool result's encoded bound, as app-host's read page. */
const RESULT_MAX_BYTES = 60_000;

type CollectionView =
  ProjectServiceRowsBinding["image"]["projection"]["collectionFacts"]["collections"][string];

const utf8Bytes = (value: unknown): number =>
  new TextEncoder().encode(JSON.stringify(value)).byteLength;

function refused(diagnostic: unknown): DataToolRefusedResultV1 {
  return Object.freeze({
    revision: 1,
    outcome: "refused",
    diagnostics: Object.freeze([serveRegisteredDiagnosticV1(diagnostic)] as const),
  });
}

function invalidOperation(
  operation: string,
  collection: string,
  path: string,
  reason: "unknown-collection" | "result-too-large",
  message: string,
  params: Readonly<Record<string, unknown>> = {},
): DataToolRefusedResultV1 {
  return refused({
    code: "KST_COLLECTION_OPERATION_INVALID",
    fault: "user",
    message,
    repair: Object.freeze({
      id: "correct-collection-operation",
      params: Object.freeze({ operation, collection, path, reason, ...params }),
    }),
  });
}

/** KST_COLLECTION_OPERATION_INVALID `unknown-collection`: the name is not saved, whether absent or only in a draft. */
function unknownCollection(
  operation: string,
  collection: string,
  saved: readonly string[],
): DataToolRefusedResultV1 {
  return invalidOperation(
    operation,
    collection.slice(0, 128),
    "collection",
    "unknown-collection",
    dataUnknownCollectionMessageV1(collection, saved),
  );
}

/** One field as `data_schema` lists it: its stored key, with no physical name or access rule. */
function schemaField(view: CollectionView, key: string): DataSchemaFieldV1 {
  const fact = view.fields[key]!;
  const relation = Object.entries(view.relations).find(
    ([, row]) => row.kind === "relationship" && row.sourceField === key,
  )?.[0];
  const type: DataFieldTypeV1 =
    fact.kind === "relationship-id"
      ? "relationship"
      : fact.kind === "enum-set"
        ? "enum"
        : fact.kind;
  const declared = fact.default;
  const defaultValue: DataJsonV1 | undefined =
    declared === undefined
      ? undefined
      : fact.kind === "date" && typeof declared === "number"
        ? // A date default is declared as epoch milliseconds; data_create takes an ISO string.
          new Date(declared).toISOString()
        : (declared as DataJsonV1);
  return Object.freeze({
    key,
    type,
    required: fact.required,
    unique: fact.unique,
    ...(defaultValue === undefined ? {} : { default: defaultValue }),
    ...(fact.enumValues === undefined ? {} : { enumValues: Object.freeze([...fact.enumValues]) }),
    ...(fact.kind === "enum-set" ? { multiple: true as const } : {}),
    ...(fact.target === undefined ? {} : { target: fact.target }),
    ...(relation === undefined ? {} : { relation }),
    ...(fact.stampWhen === undefined
      ? {}
      : {
          stampWhen:
            fact.stampWhen === "create"
              ? fact.stampWhen
              : Object.freeze({ [fact.stampWhen.field]: fact.stampWhen.value }),
        }),
  });
}

function describeSchema(
  binding: ProjectServiceRowsBinding,
  collection: string | undefined,
): DataSchemaResultV1 {
  const views = binding.image.projection.collectionFacts.collections;
  const result =
    collection === undefined
      ? dataSchemaCollectionsResultV1(
          Object.freeze(
            Object.entries(views).map(([name, view]) =>
              Object.freeze({
                name,
                ...(view.title === undefined ? {} : { title: view.title }),
                fieldCount: Object.keys(view.fields).length,
              }),
            ),
          ),
        )
      : dataSchemaFieldsResultV1(
          collection,
          Object.freeze(
            Object.keys(views[collection]!.fields).map((key) =>
              schemaField(views[collection]!, key),
            ),
          ),
        );
  const bytes = utf8Bytes(result);
  if (bytes <= RESULT_MAX_BYTES) return result;
  return invalidOperation(
    "schema",
    collection ?? "",
    collection === undefined ? "collections" : "fields",
    "result-too-large",
    `The schema is ${bytes} bytes, over the ${RESULT_MAX_BYTES}-byte bound.`,
    { bytes },
  );
}

/** A coded refusal app-host raised, as the tool's `refused` result; undefined for a system fault. */
function rowsRefusal(error: unknown): DataToolRefusedResultV1 | undefined {
  const diagnostic = projectRowsRefusal(error);
  return diagnostic === undefined ? undefined : refused(diagnostic);
}

/**
 * The data tools over the active saved revision. `withDatabasePort` lends the database the active
 * runtime uses; `data_schema` never opens it.
 */
export function createRuntimeDataTools(
  input: ActiveApplicationFenceInput & {
    readonly lifecycle: {
      withDatabasePort<T>(operation: (port: DatabasePort) => Promise<T>): Promise<T>;
    };
  },
): Required<Pick<ProtocolHost, "dataRead" | "dataSchema" | "dataCreate">> {
  /**
   * Run `act` inside the fence on the saved revision's rows binding, once `collection`, when named,
   * is one of its collections. A fence refusal answers KST_DATA_TOOL_APP_UNAVAILABLE with nothing read or written.
   */
  const fenced = async <T>(
    operation: string,
    collection: string | undefined,
    act: (binding: ProjectServiceRowsBinding, active: ActiveApplication) => Promise<T>,
  ): Promise<T | DataToolRefusedResultV1> => {
    try {
      return await withActiveApplication(input, async (active) => {
        const binding = createProjectServiceRowsBinding(
          acceptedServerArtifactFromPublication(active.publication),
        );
        const saved = Object.keys(binding.image.projection.collectionFacts.collections);
        if (collection !== undefined && !saved.includes(collection))
          return unknownCollection(operation, collection, saved);
        return act(binding, active);
      });
    } catch (error) {
      if (error instanceof ActiveApplicationRefusal)
        return dataToolFenceRefusedResultV1(error.reason);
      throw error;
    }
  };
  /** A runtime that serves no project-owned database has no rows to read or write. */
  const servesDatabase = (active: ActiveApplication) =>
    active.manifest.resources.database.kind !== "absent";

  return Object.freeze({
    dataRead: (request) =>
      fenced(request.operation, request.options.collection, async (binding, active) => {
        if (!servesDatabase(active)) return dataToolFenceRefusedResultV1("no-application");
        try {
          const read = await input.lifecycle.withDatabasePort((port) =>
            readProjectServiceRows(port, binding, request.operation, request.options),
          );
          switch (request.operation) {
            case "find":
              return dataFindResultV1(
                read as unknown as Omit<DataFindResultV1, "revision" | "outcome">,
              );
            case "count":
              return dataCountResultV1(read as { collection: string; count: number });
            case "distinct":
              return dataDistinctResultV1(
                read as unknown as Omit<DataDistinctResultV1, "revision" | "outcome">,
              );
            case "aggregate":
              return dataAggregateResultV1(
                read as unknown as Omit<DataAggregateResultV1, "revision" | "outcome">,
              );
          }
        } catch (error) {
          const refusal = rowsRefusal(error);
          if (refusal !== undefined) return refusal;
          throw error;
        }
      }),

    dataSchema: (request) =>
      fenced("schema", request.collection, async (binding) =>
        describeSchema(binding, request.collection),
      ),

    dataCreate: (request, recordedIds) =>
      fenced("createMany", request.collection, async (binding, active) => {
        if (!servesDatabase(active)) return dataToolFenceRefusedResultV1("no-application");
        // The answer is decided inside the port lease: insertProjectServiceRows writes nothing
        // unless it throws ProjectRowsCommitUnproved, so any other throw from it is a refusal,
        // KST_SHAPE_CHANGED_DURING_WRITE included although its registered fault is `system`. A throw from the lease
        // itself reaches the handler, which answers `uncertain`: a release can fail after commit.
        const { rows, keys } = createRowsByStoredKey(binding, request.collection, request.data);
        const notices =
          keys.length === 0
            ? []
            : [
                relationNameAsStoredKeyNoticeV1(
                  "data_create",
                  request.collection,
                  keys as [DataRelationKeyV1, ...DataRelationKeyV1[]],
                ),
              ];
        return input.lifecycle.withDatabasePort(async (port) => {
          try {
            return dataCreatedResultV1(
              request.collection,
              await insertProjectServiceRows(
                port,
                binding,
                rows === request.data ? request : { ...request, data: rows },
                recordedIds,
              ),
              notices,
            );
          } catch (error) {
            if (error instanceof ProjectRowsCommitUnproved) {
              const cause =
                error.cause instanceof Error ? error.cause.message : String(error.cause);
              return dataCreateUncertainResultV1(request.collection, cause.slice(0, 256), notices);
            }
            // A refusal of the rows as read names the stored key: it carries the reading too.
            return dataCreateRefusedResultV1(
              rowsRefusal(error) ?? refused(codedDiagnosticFrom(error, "data_create")),
              notices,
            );
          }
        });
      }),
  });
}
