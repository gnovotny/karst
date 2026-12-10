/**
 * The words of the managed Router query refusals (KST_ROUTER_QUERY_SOURCE_INVALID,
 * KST_ROUTER_QUERY_KEY_INVALID, KST_QUERY_CACHE_ACCESS_UNSUPPORTED): what is wrong, where, and the
 * form that works. A refusal site holds an NF occurrence and offsets; the census rewraps its
 * refusal with the authored text it was given (`positionedNativeQueryRefusalV1`), which adds the
 * one-based line:column and, from the span's text, the name of the function or value refused.
 */
import type {
  NativeRouterQueryAuthorityReason,
  NativeRouterQueryKeyReason,
  NativeRouterQuerySourceReason,
} from "./native-router-query-census";

/** A one-based line and UTF-16 column. */
export interface NativeQueryRefusalPositionV1 {
  readonly line: number;
  readonly column: number;
}

/** What a refusal site knows beyond its span, used only for the message. */
export interface NativeQueryRefusalHintsV1 {
  /**
   * The refused source or value: an identifier, null for an inline function, undefined for none
   * to name. Without the key the census takes it from the span's text.
   */
  readonly subject?: string | null | undefined;
  /** The query's static key, for the example. */
  readonly routerKey?: string;
  /** A `lost-reference` at a server-code use of a query value (`refuseServerQueryValues`). */
  readonly serverValue?: true;
}

/** `path:line:column`, or `path:offset` when no text was at hand. */
export function nativeQueryRefusalWhereV1(
  path: string,
  start: number,
  position: NativeQueryRefusalPositionV1 | undefined,
): string {
  return position === undefined
    ? `${path}:${start}`
    : `${path}:${position.line}:${position.column}`;
}

const IDENTIFIER = /^[A-Za-z_$][\w$]*$/u;

const FUNCTION_LITERAL = /^(?:async\s+)?(?:function\b|\(|[A-Za-z_$][\w$]*\s*=>)/u;

/**
 * The subject a span's text names: the name when it is one identifier, null for a function
 * literal, else undefined (the message then names only the position).
 */
export function nativeQueryRefusalSubjectV1(text: string | undefined): string | null | undefined {
  if (text === undefined) return undefined;
  const trimmed = text.trim();
  return IDENTIFIER.test(trimmed) ? trimmed : FUNCTION_LITERAL.test(trimmed) ? null : undefined;
}

/**
 * The form a query source takes, named `name`, then the query over it under `key`. `lead` says
 * where the declaration goes.
 */
function sourceForm(lead: string, name: string, key: string): string {
  return (
    `${lead} \`const ${name} = GET(async () => { "use server"; return find({ collection: "<the name passed to collection(...)>" }); });\` ` +
    '(`import { GET } from "@solidjs/web/server-functions"` and `import { find } from "karst/db"`; export it when another module imports it). ' +
    "A `collection(...)` value is a schema only: read rows with `find`, which takes `where`, `sort` and `limit` (topic `data`). " +
    `Then pass it: \`query(${name}, ${JSON.stringify(key)})\`.`
  );
}

function sourceName(hints: NativeQueryRefusalHintsV1): string {
  return typeof hints.subject === "string" ? hints.subject : "loadRows";
}

/** ` `name``, ` (an inline function)` or nothing, after the noun that names the subject. */
function subjectWords(hints: NativeQueryRefusalHintsV1): string {
  return typeof hints.subject === "string"
    ? ` \`${hints.subject}\``
    : hints.subject === null
      ? " (an inline function)"
      : "";
}

export function nativeQuerySourceRefusalTextV1(
  reason: NativeRouterQuerySourceReason,
  where: string,
  hints: NativeQueryRefusalHintsV1,
): string {
  const key = hints.routerKey ?? "rows";
  const name = sourceName(hints);
  const subject = subjectWords(hints);
  const queryName = typeof hints.subject === "string" ? hints.subject : "tasks";
  switch (reason) {
    case "non-callable":
      return (
        `The query source${subject} at ${where} is not a server function: a \`query(fn, key)\` source runs on the server, so its body starts with "use server". ` +
        sourceForm(
          typeof hints.subject === "string"
            ? `Where \`${name}\` is declared, write it as`
            : "Declare it at module level as",
          name,
          key,
        )
      );
    case "dynamic-source":
      return (
        `The query source${subject} at ${where} is not a server function named directly: ` +
        "it is a local name, an alias, a component value or a computed value, so Karst cannot tell which server function the query runs. " +
        sourceForm(
          "Declare it at module level, outside every component and function, as",
          name,
          key,
        )
      );
    case "effectful":
      return (
        `The query source${subject} at ${where} writes to the database ` +
        "(such as a karst/db `create`, `update` or `remove` call, or a `drizzle` insert, update or delete). A query only reads, and Router runs it again on every refresh. " +
        "Move the write into its own server function called through a Router `action(...)`, and keep only reads in the query source."
      );
    case "lost-reference":
      return hints.serverValue === true
        ? `Server code uses the Router query${subject} at ${where} as a value. ` +
            `Server code may only read \`${queryName}.key\` or call \`${queryName}.keyFor(...)\`; to read the data on the server, call the server function the query wraps.`
        : `Karst cannot trace the Router query use${subject} at ${where} to one query declaration and its server function. ` +
            'Declare the query as `const tasks = query(listTasks, "tasks")` at module level or directly in a component body, with `listTasks` a server function, and use it only by calling it where the data is read: `tasks()`. Pass the data, not the query, to other components.';
    case "ambiguous":
      return (
        `The Router query${subject} at ${where} matches more than one query declaration or server function. ` +
        'Give each query one declaration with its own name, `const tasks = query(listTasks, "tasks")`, and pass its server function by its own name.'
      );
    case "unbound-projection":
      return (
        `The \`query(...)\` call at ${where} is not the whole value of a declaration at module level or directly in a component body. ` +
        'Declare it there as `const tasks = query(listTasks, "tasks")` and call `tasks()` where the data is read.'
      );
  }
}

export function nativeQueryKeyRefusalTextV1(
  reason: NativeRouterQueryKeyReason,
  where: string,
  input: { readonly routerKey?: string; readonly other?: string },
): string {
  switch (reason) {
    case "dynamic-key":
      return (
        `The key of the \`query(...)\` call at ${where} is not a string literal (a key that reads a prop, signal or local of a component is computed too). ` +
        'Write the key as a literal and pass changing values as arguments: `const task = query(getTask, "task")`, then `task(id)`.'
      );
    case "empty-key":
      return `The key of the \`query(...)\` call at ${where} is an empty string. Give it a non-empty literal: \`query(listTasks, "tasks")\`.`;
    case "reserved-key":
      return `The key ${JSON.stringify(input.routerKey ?? "")} of the \`query(...)\` call at ${where} contains \`~karst~\`, which Karst reserves. Choose a key without it, as in \`query(listTasks, "tasks")\`.`;
    case "duplicate-query":
      return (
        `The \`query(...)\` call at ${where} has the same server function and key ${JSON.stringify(input.routerKey ?? "")} as the query at ${input.other ?? "another declaration"}. ` +
        "Give this declaration its own key, or export the first declaration and import it here."
      );
  }
}

export function nativeQueryAuthorityRefusalTextV1(
  reason: NativeRouterQueryAuthorityReason,
  where: string,
): string {
  const only =
    "Karst owns Router's query cache and refreshes its queries itself, so use `query` only as a declaration's value: `const tasks = query(listTasks, \"tasks\")`.";
  switch (reason) {
    case "cache-write":
      return (
        `The code at ${where} writes Router's query cache with \`query.set\`. Remove it. ` +
        "To show a change before the server answers, wrap the action in `withOptimism` from karst/reactive-data (topic `server-operations`); " +
        `Router refreshes active queries after every action. ${only}`
      );
    case "dynamic-query-member":
      return `The code at ${where} reads a member of \`query\` by index (\`query[...]\`). Remove it. ${only}`;
    case "query-factory-escape":
      return (
        `The code at ${where} uses \`query\` other than as a declaration's value: a \`query(...)\` call that is not a declaration's whole value, ` +
        `a member such as \`query.clear\`, or \`query\` itself passed or stored. ${only}`
      );
    case "router-namespace-escape":
      return (
        `The code at ${where} passes or stores the whole @solidjs/router module (a namespace import used as a value, or \`import()\` of it), which exposes \`query\` and its cache. ` +
        'Import the names you use instead: `import { query, useNavigate } from "@solidjs/router"`.'
      );
  }
}
