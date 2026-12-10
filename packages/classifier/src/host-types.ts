// What the classifier reads of its host, declared with only the members it reads; nothing here
// imports project-service. The host's own types satisfy these where it builds the classifier
// (`classifier-stores.ts`, `classifier-authoring-requests.ts`, `compose-serving.ts`); typecheck
// proves it there.
import type {
  CatalogComponentClassesV1,
  CatalogComponentRootV1,
} from "@karst/catalog/component-classes";
import type {
  ExpressionSlotFact,
  JsonValue,
  ModuleExecutor,
  ScopeBindingFact,
} from "@karst/nf-core";
import type {
  NfCollectionFieldV1,
  NfMovedDeclarationV1,
  NfNodeHandleV1,
  NfOperationResultV1,
  NfRouteParamsTargetV1,
} from "@karst/nf-transform/nf-operations";
import type { TemplateCollectionDescriptorV1 } from "@karst/nf-transform/template/specialization";
import type {
  SourceTargetNfEditV1,
  TemplateLiteralJsonV1,
} from "@karst/authoring-surface/source-target-contract";
import type { ApplicationOperationV1 } from "@karst/authoring-surface/application-projection-contract";

import type {
  ClassifierBlueprintRead,
  ClassifierCatalogBlueprint,
  ClassifierCatalogSlot,
  ClassifierCatalogTemplate,
  ClassifierFill,
  ClassifierTemplateRef,
} from "./construction-pool.js";
import type { ClassifierSettingsStore } from "./settings-store.js";

/** Pi's classifier model as the client reads it; `classify` takes it back with the request's model id. */
export interface ClassifierPiModelV1 {
  readonly name: string;
  readonly api: string;
}

/** Pi's model registry, as the service's Pi port serves it. */
export interface ClassifierModels {
  getModelOfType(
    type: "classifier",
    provider: string,
    id: string,
  ): Promise<ClassifierPiModelV1 | undefined>;
  /** Undefined when Pi holds no credential for `provider`. */
  checkAuth(provider: string): Promise<unknown>;
  /**
   * `context.questions`: each question in the form its API reads (`piQuestion`). Pi's model and
   * context types are narrower than `model` and `context`; it accepts them by method-parameter
   * bivariance. `exchange`: the call's one HTTP exchange, `sent` its body when that was text.
   */
  classify(
    model: ClassifierPiModelV1 & { readonly id: string },
    context: { readonly state: unknown; readonly questions: Readonly<Record<string, unknown>> },
    options: {
      readonly signal?: AbortSignal;
      readonly maxRetries?: number;
      readonly fetch?: typeof globalThis.fetch;
    },
  ): Promise<{
    readonly result: {
      /** A score answer is never asked for. */
      readonly answers: Readonly<
        Record<
          string,
          | { readonly type: "bool"; readonly probability: number }
          | {
              readonly type: "choice";
              readonly choice: string;
              readonly confidence: number;
              readonly probabilities: Readonly<Record<string, number>>;
            }
          | { readonly type: "score" }
        >
      >;
      readonly usage?: { readonly input: number; readonly output: number };
      readonly stopReason: string;
      readonly errorMessage?: string;
    };
    readonly exchange: {
      readonly requested: boolean;
      readonly sent: string | null;
      readonly status: number | null;
      readonly response: string | null;
    };
  }>;
}

/** The settings store the controller reads per turn. */
export interface HostClassifierStoresV1 {
  readonly settings: Pick<ClassifierSettingsStore, "read">;
}

/** A program's mount site, sent whole beside a generation run's state. */
export interface HostMountContextV1 {
  readonly modulePath: string;
  readonly moduleSource: string | null;
  readonly propsExpression: string | null;
  readonly propsExpressionOmitted?: true;
}

/** One field a Where slot may constrain, with its enum values and their colors. */
export interface WhereFieldFact {
  readonly name: string;
  readonly kind: "text" | "number" | "boolean" | "enum" | "relationship" | "date" | "blob" | "json";
  readonly required: boolean;
  readonly values?: readonly string[];
  readonly colors?: readonly { readonly value: string; readonly color: string }[];
  /** A filter field that is a multiple enum. */
  readonly multiple?: true;
}

/** A coded diagnostic of the host, forwarded whole where the classifier passes a refusal through. */
export interface HostDiagnosticV1 {
  readonly code: string;
  readonly fault: "user" | "system";
  readonly message: string;
  readonly repair: { readonly id: string; readonly params?: Readonly<Record<string, JsonValue>> };
}

/** A coded refusal of a catalog open or read. */
export interface HostCatalogRefusedV1 {
  readonly kind: "refused";
  readonly diagnostics: readonly HostDiagnosticV1[];
}

/**
 * The read-only catalog session the controller reads, at one basis: the members of
 * `CLASSIFIER_CATALOG_MEMBERS_V1`, each result as the controller reads it.
 */
export interface HostCatalogSessionV1 {
  list():
    | {
        readonly kind: "listed";
        readonly templates: readonly ClassifierCatalogTemplate[];
        readonly blueprints: readonly (ClassifierCatalogBlueprint & {
          readonly targets: readonly ("project" | "program")[];
        })[];
      }
    | HostCatalogRefusedV1;
  readBlueprint(
    blueprint: string,
    params: Readonly<Record<string, TemplateLiteralJsonV1>>,
  ): Promise<({ readonly kind: "blueprint" } & ClassifierBlueprintRead) | HostCatalogRefusedV1>;
  read(
    template: ClassifierTemplateRef,
    fills: Readonly<Record<string, ClassifierFill>>,
    at?: NfRouteParamsTargetV1,
  ):
    | { readonly kind: "read"; readonly slots: readonly ClassifierCatalogSlot[] }
    | HostCatalogRefusedV1;
  expressionSlot(
    template: ClassifierTemplateRef,
    slot: string,
    upstream: Readonly<Record<string, string>>,
  ):
    | {
        readonly kind: "expression";
        readonly slot: ExpressionSlotFact;
        readonly scope: readonly ScopeBindingFact[];
      }
    | { readonly kind: "none" | "refused" };
  ownedDeclarations():
    | { readonly kind: "owned"; readonly declarations: readonly HostOwnedDeclarationV1[] }
    | HostCatalogRefusedV1;
  elementFacts(
    element: Required<NfNodeHandleV1>,
  ): { readonly kind: "element"; readonly facts: HostElementFactsV1 } | HostCatalogRefusedV1;
  declarationFacts(
    declaration: Required<NfNodeHandleV1>,
  ):
    | { readonly kind: "declaration"; readonly facts: HostDeclarationFactsV1 }
    | { readonly kind: "none" }
    | HostCatalogRefusedV1;
  check(
    request:
      | { readonly nfEdit: SourceTargetNfEditV1 }
      | { readonly batch: readonly ApplicationOperationV1[] },
  ): Promise<HostEditCheckV1>;
  collections():
    | { readonly kind: "collections"; readonly collections: readonly HostCollectionV1[] }
    | HostCatalogRefusedV1;
  collectionFieldPlaces(
    collection: HostCollectionV1,
    fields: readonly NfCollectionFieldV1[],
  ): HostCollectionFieldPlacesV1;
  /**
   * Each fill as the session reads it: a route placement may leave out `path`, which the producer's
   * parameter type requires; it accepts these by method-parameter bivariance.
   */
  pageFiles(
    fills: readonly {
      readonly template: ClassifierTemplateRef;
      readonly fills: Readonly<Record<string, { readonly kind: string }>>;
      readonly placement: { readonly kind: string };
    }[],
  ): readonly (string | undefined)[];
}

/** The generated catalog values of the session, read once per turn. */
export interface HostCatalogValuesV1 {
  readonly componentClasses: Readonly<Partial<Record<string, CatalogComponentClassesV1>>>;
  readonly componentRoots: Readonly<Partial<Record<string, CatalogComponentRootV1>>>;
  readonly componentsRenderingChildrenOnce: readonly string[];
}

/** Where an element or a component-scoped declaration renders. */
type HostRenderScopeV1 =
  | { readonly scope: "once" }
  | { readonly scope: "repeated"; readonly reason: "loop" | "uses" }
  | { readonly scope: "unknown"; readonly reason: string };

/** What an element's tag names. */
export type HostElementTagV1 =
  | { readonly kind: "intrinsic"; readonly tag: string }
  | { readonly kind: "catalog"; readonly tag: string; readonly component: string }
  | {
      readonly kind: "project";
      readonly tag: string;
      readonly component: { readonly path: string; readonly name: string };
    }
  | { readonly kind: "unknown"; readonly tag: string };

/** A literal value as source writes it. */
export type HostLiteralV1 =
  | { readonly kind: "string"; readonly value: string }
  | { readonly kind: "number"; readonly value: number }
  | { readonly kind: "boolean"; readonly value: boolean };

/** The facts of one element of the basis NF (`elementFacts`). */
export interface HostElementFactsV1 {
  readonly element: Required<NfNodeHandleV1>;
  readonly tag: HostElementTagV1;
  /** Its explicit attributes in source order; `spreadAfter`: a spread attribute follows it. */
  readonly attributes: readonly ({ readonly name: string; readonly spreadAfter: boolean } & (
    | { readonly value: "string"; readonly text: string }
    | { readonly value: "number"; readonly number: number }
    | { readonly value: "boolean"; readonly boolean: boolean }
    | { readonly value: "expression" }
  ))[];
  readonly spread: boolean;
  readonly content:
    | { readonly kind: "none" }
    | { readonly kind: "text"; readonly text: string }
    | { readonly kind: "other" };
  readonly holder:
    | {
        readonly kind: "element" | "fragment";
        readonly parent: Required<NfNodeHandleV1>;
        readonly children: readonly Required<NfNodeHandleV1>[];
      }
    | { readonly kind: "other" };
  readonly repeating?: {
    readonly construct: Required<NfNodeHandleV1>;
    readonly itemRoot: boolean;
  };
  readonly instance?: string;
  readonly writable: boolean;
  readonly renderScope: HostRenderScopeV1;
}

/** A declaration whose value the classifier may edit (`declarationFacts`). */
export interface HostDeclarationFactsV1 {
  readonly form: "const" | "signal";
  readonly literal: Required<NfNodeHandleV1>;
  readonly value: HostLiteralV1;
  readonly scope:
    | { readonly kind: "module" }
    | {
        readonly kind: "component";
        readonly component: { readonly path: string; readonly name: string };
        readonly renderScope: HostRenderScopeV1;
      };
  readonly reads: readonly { readonly path: string; readonly at: readonly number[] }[];
  readonly instance?: string;
  readonly writable: boolean;
  readonly executor: ModuleExecutor;
}

/** A module-level declaration a template instance owns. */
export interface HostOwnedDeclarationV1 {
  readonly instance: string;
  readonly path: string;
  readonly name: string;
  readonly index: number;
}

/** One field-list slot of one template instance that shows a collection's fields. */
export interface HostCollectionSlotPlaceV1 {
  readonly class:
    | "assembly"
    | "derived"
    | "shows"
    | "stored"
    | "default-list"
    | "blocked"
    | "borrowed";
  readonly instance: string;
  readonly address: string;
  readonly node: string;
  readonly slot: string;
  readonly source: "create-fields" | "edit-fields" | "row-keys" | "filter-fields";
  readonly template: string;
  readonly entries?: JsonValue;
  readonly shown?: readonly string[];
  readonly module: string;
  readonly name: string;
  readonly route?: string;
  readonly assembly?: { readonly id: string; readonly part: string };
}

export type HostCollectionPlaceV1 =
  | HostCollectionSlotPlaceV1
  | {
      readonly class: "hand-written";
      readonly module: string;
      readonly uses: readonly ("operation" | "table")[];
    };

/** A collection of the basis, its owner and every place that shows its fields (`collections`). */
export interface HostCollectionV1 {
  readonly name: string;
  readonly declaration: { readonly path: string; readonly index: number; readonly name?: string };
  readonly fields:
    | readonly { readonly name: string; readonly descriptor: TemplateCollectionDescriptorV1 }[]
    | "unreadable";
  readonly owner:
    | {
        readonly kind: "assembly";
        readonly assembly: string;
        readonly param: string;
        readonly recorded: JsonValue;
        readonly fields: Readonly<Record<string, JsonValue>>;
      }
    | {
        readonly kind: "instance";
        readonly instance: string;
        readonly slot: string;
        readonly recorded: Readonly<Record<string, JsonValue>>;
      }
    | { readonly kind: "source" }
    | { readonly kind: "none"; readonly reason: "template-instance"; readonly instance: string }
    | {
        readonly kind: "none";
        readonly reason: "needs-repair";
        readonly instance?: string;
        readonly assembly?: string;
        readonly repair?: {
          readonly code: string;
          readonly cause: string;
          readonly id: string;
          readonly params: Readonly<Record<string, JsonValue>>;
        };
      };
  readonly places: readonly HostCollectionPlaceV1[];
}

/** What each place of a collection does with new fields (`collectionFieldPlaces`). */
export type HostCollectionFieldPlacesV1 =
  | {
      readonly kind: "places";
      readonly places: readonly ((
        | { readonly verdict: "follows" }
        | { readonly verdict: "derives" }
        | { readonly verdict: "takes"; readonly value: readonly JsonValue[] }
        | {
            readonly verdict: "cannot";
            readonly reason: "blocked" | "borrowed" | "hand-written" | "cards" | "steps";
          }
        | {
            readonly verdict: "cannot";
            readonly reason: "kind";
            readonly fields: readonly string[];
          }
        | {
            readonly verdict: "cannot";
            readonly reason: "shown";
            readonly columns: readonly string[];
          }
        | { readonly verdict: "refuses"; readonly reason: "steps" }
      ) & { readonly place: HostCollectionPlaceV1 })[];
      /**
       * The value colors (`field-colors`) a new enum field joins, and the decimals
       * (`field-decimals`) a new number field with `decimals` joins: each is cleared in its
       * instance's update, which computes it again; a `blocked` one is left.
       */
      readonly derived: readonly {
        readonly instance: string;
        readonly address: string;
        readonly template: string;
        readonly assembly?: { readonly id: string; readonly part: string };
        readonly blocked?: true;
      }[];
    }
  | { readonly kind: "refused"; readonly reason: "unreadable" }
  | {
      readonly kind: "refused";
      readonly reason:
        | "name-taken"
        | "required-without-default"
        | "missing-target"
        | "invalid-field";
      readonly field: string;
    };

/** What an `nf-edit` or batch would do at the basis, short of preparing it (`check`). */
export type HostEditCheckV1 =
  | {
      readonly kind: "checked";
      readonly changed: boolean;
      readonly operations?: readonly NfOperationResultV1[];
      /** A batch's entry outcomes in submitted order. */
      readonly entries?: readonly {
        readonly changed: boolean;
        readonly declarations?: readonly NfMovedDeclarationV1[];
      }[];
      /** The declarations the edit leaves unread, which stay in source. */
      readonly unreferenced: readonly {
        readonly path: string;
        readonly component?: string;
        readonly names: readonly string[];
      }[];
    }
  | {
      readonly kind: "refused";
      readonly diagnostics: readonly HostDiagnosticV1[];
      /** The batch entries the refusal belongs to. */
      readonly entries?: readonly number[];
    };
