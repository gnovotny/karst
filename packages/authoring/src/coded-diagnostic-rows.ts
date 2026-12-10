import type { ColdFactDiagnostic } from "./project-revision-preparer.js";

const DIAGNOSTIC_CODE = /^KST_[A-Z0-9_]+$/;

type CodedDiagnosticRowsV1 = readonly [ColdFactDiagnostic, ...ColdFactDiagnostic[]];

const text = (value: unknown): string | undefined =>
  typeof value === "string" && value.length > 0 ? value : undefined;

const plainRecord = (value: unknown): Readonly<Record<string, unknown>> | undefined =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Readonly<Record<string, unknown>>)
    : undefined;

/**
 * The package a package specifier names (`lodash/debounce` is `lodash`, `@scope/pkg/sub` is
 * `@scope/pkg`). Undefined for a project path, a `#` subpath import, a URL and a `karst`
 * capability, which need no `dependency_add`.
 */
const specifierPackage = (specifier: string): string | undefined => {
  if (/^(?:\.{0,2}\/|#|[a-z][a-z0-9+.-]*:)/iu.test(specifier)) return undefined;
  const name = specifier
    .split("/")
    .slice(0, specifier.startsWith("@") ? 2 : 1)
    .join("/");
  return name === "karst" ? undefined : name;
};

/**
 * A row without its own message names its code, reason, binding and module path, e.g.
 * `KST_EXECUTION_PROFILE_UNSUPPORTED unknown-global: FormData in src/app.tsx`.
 */
function rowMessage(
  code: string,
  row: Readonly<Record<string, unknown>>,
  params: Readonly<Record<string, unknown>>,
): string {
  const reason = text(row.reason) ?? text(params.reason);
  const subject = text(params.binding) ?? text(row.localName);
  const path = text(row.modulePath) ?? text(row.file);
  const head = reason === undefined ? code : `${code} ${reason}`;
  const where =
    subject !== undefined && path !== undefined && subject !== path
      ? `${subject} in ${path}`
      : (subject ?? path);
  const located = where === undefined ? head : `${head}: ${where}`;
  const cause = text(params.cause) ?? text(params.kind);
  const message = cause === undefined ? located : `${located} (${cause})`;
  const form = admittedForm(params);
  if (form === undefined) return message;
  // An overlap's form is a sentence of its own; a construct's continues its kind.
  return `${message}${params.reason === "ownership-overlap" ? "." : ":"} ${form}`;
}

/**
 * The admitted form a KST_EXECUTION_PROFILE_UNSUPPORTED row's own params determine, as the next
 * write; undefined for a row whose params name none.
 */
function admittedForm(params: Readonly<Record<string, unknown>>): string | undefined {
  switch (params.kind) {
    case "jsx-condition-in-conditional-branch":
      return (
        "a JSX condition inside a branch of another condition, such as {a ? (b && <X />) : null} or " +
        "{a ? <X /> : b ? <Y /> : null}. Write the inner condition as <Show when={b}><X /></Show>, " +
        "and a ? : chain as <Switch fallback={…}> with one <Match when={…}> per case; the last else is the fallback."
      );
    case "jsx-and-condition-under-or":
      return "a JSX && condition under || or ??, such as a && <X /> || c. Write it as a ? <X /> : c.";
    case "DynamicImport": {
      if (params.replacement !== "use-static-import") return undefined;
      const specifier = text(params.specifier);
      // A computed specifier names no module: both forms, since it may name a package.
      if (specifier === undefined)
        return (
          "Import the module statically at the top of the module. For a package, add it with " +
          'dependency_add and import its name: import { … } from "name".'
        );
      const name = specifierPackage(specifier);
      if (name !== undefined)
        return (
          `Add ${name} with dependency_add if it is not installed, then import it statically ` +
          `at the top of the module: import { … } from ${JSON.stringify(specifier)}.`
        );
      // A project path, or a vendored URL: a known npm CDN URL refuses KST_CDN_URL_IMPORT, which
      // names its package, before preparation.
      return (
        `Replace import(${JSON.stringify(specifier)}) with a static import at the top of the module: ` +
        `import { … } from ${JSON.stringify(specifier)}.`
      );
    }
    default:
      break;
  }
  const binding = text(params.binding);
  const users = Array.isArray(params.users) ? params.users.filter((user) => text(user)) : [];
  if (params.reason !== "ownership-overlap" || binding === undefined || users.length === 0)
    return undefined;
  const importers = users.length === 1 ? `${users[0]} runs` : `${users.join(", ")} run`;
  return (
    `${importers} as an ES module and import${users.length === 1 ? "s" : ""} ${binding}, which is ` +
    `interpreted. Add "use esm" as the first line of ${binding}.`
  );
}

function codedRow(value: unknown): ColdFactDiagnostic | undefined {
  const row = plainRecord(value);
  if (row === undefined) return undefined;
  const code = row.code;
  const fault = row.fault;
  const repair = plainRecord(row.repair);
  if (
    typeof code !== "string" ||
    !DIAGNOSTIC_CODE.test(code) ||
    (fault !== "user" && fault !== "system") ||
    repair === undefined ||
    typeof repair.id !== "string"
  )
    return undefined;
  const params = plainRecord(repair.params) ?? {};
  const file = text(row.file) ?? text(row.modulePath);
  const node = text(row.node);
  const line =
    typeof row.line === "number" && Number.isSafeInteger(row.line) ? row.line : undefined;
  const col = typeof row.col === "number" && Number.isSafeInteger(row.col) ? row.col : undefined;
  return Object.freeze({
    code,
    fault,
    message: text(row.message) ?? rowMessage(code, row, params),
    ...(node === undefined ? {} : { node }),
    ...(file === undefined ? {} : { file }),
    ...(line === undefined ? {} : { line }),
    ...(col === undefined ? {} : { col }),
    repair: Object.freeze({ id: repair.id, params: Object.freeze({ ...params }) }),
  });
}

/**
 * One diagnostic per row of a thrown coded refusal that carries its complete row set
 * (`error.diagnostics`, e.g. every unknown global of an interpreter admission). Each row keeps its
 * own code, fault and typed repair, and names its module path as `file`. Undefined when the error
 * is uncoded, carries no rows, or any row is not a coded diagnostic: the caller then reports the
 * error's own top-level row.
 */
export function codedDiagnosticRowsV1(error: unknown): CodedDiagnosticRowsV1 | undefined {
  if (typeof error !== "object" || error === null) return undefined;
  const { code, diagnostics } = error as {
    readonly code?: unknown;
    readonly diagnostics?: unknown;
  };
  if (
    typeof code !== "string" ||
    !DIAGNOSTIC_CODE.test(code) ||
    !Array.isArray(diagnostics) ||
    diagnostics.length === 0
  ) {
    return undefined;
  }
  const rows: ColdFactDiagnostic[] = [];
  for (const value of diagnostics) {
    const row = codedRow(value);
    if (row === undefined) return undefined;
    rows.push(row);
  }
  return Object.freeze(rows) as unknown as CodedDiagnosticRowsV1;
}
