/** Coded refusals raised inside the executor and settled as a `refused` outcome. */
import type { Repair } from "../proto";

export type NfRefusalReasonV1 =
  | "unsupported-construct"
  | "comment-placement"
  | "text-handle"
  | "ambiguous-node"
  | "name-collision"
  | "capture"
  | "reserved-export"
  | "import-cycle"
  | "load-time-holder"
  | "kind-change"
  | "prop-type";

/**
 * Application reasons shared with text semantic edits (KST_SOURCE_OPERATION_INAPPLICABLE), and the JSX reasons that
 * depend on the target's source: `jsx-holder` (the target is not the content of an element or
 * fragment), `joined-text` (removing it would join the texts around it), `absent-property` and
 * `spread-property` (an element without the explicit attribute, with or without a spread that
 * may supply it), and `moved` (a handle to a node an earlier `jsx.move` took to another module).
 */
export type NfApplicationReasonV1 =
  | "target"
  | "placement"
  | "alias"
  | "declaration"
  | "jsx-form"
  | "expression"
  | "import-binding"
  | "empty-module"
  | "jsx-holder"
  | "joined-text"
  | "absent-property"
  | "spread-property"
  | "moved"
  | "unproven-reference"
  | "still-referenced"
  | "record-reference";

export class NfOperationRefusal extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly repair: Repair,
  ) {
    super(`${code}: ${message}`);
  }
}

/** KST_EDIT_OPERATION_REFUSED: an NF-specific refusal. `params` adds reason-specific fields (`prop-type`: `prop`, `untyped`). */
export function refuseNf(
  reason: NfRefusalReasonV1,
  path: string,
  message: string,
  params?: Readonly<Record<string, string>>,
): never {
  throw new NfOperationRefusal("KST_EDIT_OPERATION_REFUSED", message, {
    id: "fix-nf-operation",
    params: { reason, path, ...params },
  });
}

/** One site a refactor refusal names: its module, 1-based line and reference kind or unproven reason. */
export interface NfRefusalSiteV1 {
  readonly path: string;
  readonly line: number;
  readonly kind: string;
}

/** Sites a refusal lists; `siteCount` gives the total. */
export const NF_REFUSAL_SITE_CAP = 20;

/**
 * KST_SOURCE_OPERATION_INAPPLICABLE: the operation cannot apply to the working candidate. `sites` lists the sites behind an
 * `unproven-reference`, `still-referenced` or `record-reference` refusal, capped at
 * `NF_REFUSAL_SITE_CAP`, each as `<path>:<line>:<kind>` (repair params are scalars).
 */
export function refuseApply(
  index: number,
  operation: string,
  reason: NfApplicationReasonV1,
  detail: string,
  sites?: readonly NfRefusalSiteV1[],
): never {
  throw new NfOperationRefusal("KST_SOURCE_OPERATION_INAPPLICABLE", detail, {
    id: "fix-source-operation",
    params: {
      index,
      operation,
      reason,
      detail,
      ...(sites === undefined
        ? {}
        : {
            sites: sites
              .slice(0, NF_REFUSAL_SITE_CAP)
              .map((site) => `${site.path}:${site.line}:${site.kind}`),
            siteCount: sites.length,
          }),
    },
  });
}

/** KST_SOURCE_TARGET_STALE `node-handle`: the handle's content id is absent from the observed module. */
export function refuseStaleHandle(index: number, path: string, id: string): never {
  throw new NfOperationRefusal(
    "KST_SOURCE_TARGET_STALE",
    `node ${id} is absent from the observed revision of ${path}; read the current revision again`,
    { id: "reread-source-basis", params: { index, reason: "node-handle", path } },
  );
}

/** KST_SOURCE_REQUEST_INVALID: the request names a path, identifier or alias outside its grammar. */
export function refuseRequest(
  index: number,
  reason: "invalid-path" | "invalid-identifier" | "request-shape",
  field: string,
  message: string,
): never {
  throw new NfOperationRefusal("KST_SOURCE_REQUEST_INVALID", message, {
    id: "fix-source-request",
    params: { component: "nf-operations", reason, field, index },
  });
}

/** KST_SOURCE_REQUEST_INVALID `invalid-path`: a route's full path is taken; `expected` names a free one when its static prefix can be numbered. */
export function refuseRoutePath(index: number, message: string, expected?: string): never {
  throw new NfOperationRefusal("KST_SOURCE_REQUEST_INVALID", message, {
    id: "fix-source-request",
    params: {
      component: "nf-operations",
      reason: "invalid-path",
      field: "path",
      index,
      ...(expected === undefined ? {} : { expected }),
    },
  });
}

/**
 * The files a file-pages route refusal names: `file` is the page file the edit creates, removes or
 * edits; `moveFrom`/`moveTo` a page file that moves into its folder's `index` first.
 */
export interface NfFilePageEditV1 {
  readonly file?: string;
  readonly moveFrom?: string;
  readonly moveTo?: string;
}

/**
 * KST_SOURCE_REQUEST_INVALID `operation-precondition`: a route operation edits a `createRouter` table, and this
 * project's pages are files. `expected` states the file edit that does it;
 * `edit` names its files.
 */
export function refuseFilePageRoute(
  index: number,
  operation: string,
  directory: string,
  expected: string,
  edit: NfFilePageEditV1,
): never {
  throw new NfOperationRefusal(
    "KST_SOURCE_REQUEST_INVALID",
    `${operation} edits a createRouter table; this project's pages are files under ${directory}: ${expected}`,
    {
      id: "fix-source-request",
      params: {
        component: "nf-operations",
        reason: "operation-precondition",
        field: "kind",
        index,
        expected,
        ...(edit.file === undefined ? {} : { file: edit.file }),
        ...(edit.moveFrom === undefined || edit.moveTo === undefined
          ? {}
          : { moveFrom: edit.moveFrom, moveTo: edit.moveTo }),
      },
    },
  );
}

/**
 * KST_ROUTER_TABLE_MISSING: a route operation edits the Router table, and the project has none: no module-level
 * `createRouter({ routes: [...] })` table, and its pages are not files. `entry` is the client
 * entry module that would hold the table. `component` is the component a `route.remove` or
 * `route.record` names, which no route renders.
 */
export function refuseNoRouteTable(
  index: number,
  operation: string,
  entry: string,
  component?: string,
): never {
  const repair =
    component !== undefined
      ? `no route renders ${component}`
      : `move the content ${entry}'s default export renders into a page component, such as \`Home\`, add \`const Router = createRouter({ routes: [{ path: "/", component: Home }] })\` (from "@solidjs/router") and render \`<Router>{(props) => props.children}</Router>\` from the default export, then repeat the operation; or use file pages`;
  throw new NfOperationRefusal(
    "KST_ROUTER_TABLE_MISSING",
    `${operation} edits the Router table, and this project has none: ${repair}`,
    { id: "add-router-table", params: { index, operation, entry } },
  );
}

/** KST_REMOVAL_LEAVES_DEPENDENTS: a route or module removal would leave child routes, an unreadable menu link, declarations, importers or an assembly record behind. */
export function refuseRemoval(
  path: string,
  reason: "child-routes" | "menu" | "declarations" | "importers" | "assembly-record",
  message: string,
): never {
  throw new NfOperationRefusal("KST_REMOVAL_LEAVES_DEPENDENTS", message, {
    id: "fix-route-removal",
    params: { path, reason },
  });
}

/**
 * Why `collection.field.add` refuses (KST_COLLECTION_FIELD_ADD_REFUSED). With `invalid-field`, `rule` is the collection
 * decoder's reason (`collectionFieldRefusalV1`).
 */
export type NfCollectionFieldReasonV1 =
  | "no-declaration"
  | "fields-form"
  | "name-taken"
  | "required-without-default"
  | "missing-target"
  | "invalid-field";

/** KST_COLLECTION_FIELD_ADD_REFUSED: the fields cannot be added to the named collection declaration. Nothing changes. */
export function refuseCollectionField(
  path: string,
  collection: string,
  reason: NfCollectionFieldReasonV1,
  message: string,
  field?: { readonly name: string; readonly rule?: string },
): never {
  throw new NfOperationRefusal("KST_COLLECTION_FIELD_ADD_REFUSED", message, {
    id: "fix-collection-field",
    params: {
      path,
      collection,
      reason,
      ...(field === undefined
        ? {}
        : { field: field.name, ...(field.rule === undefined ? {} : { rule: field.rule }) }),
    },
  });
}
