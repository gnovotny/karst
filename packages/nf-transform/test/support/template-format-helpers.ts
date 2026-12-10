import type { InterpreterProfile } from "@karst/nf-core";

import { applyNfOperationsV1 } from "../../src/nf-operations/index";
import {
  exportedValueNamesV1,
  normalizeProjectModulesSync,
  type ProjectSource,
} from "../../src/project";
import {
  fillTemplate,
  lowerTemplateExpressionSourceV1,
  type FilledTemplate,
  type TemplateFillResult,
} from "../../src/template/fill";
import { placeFilledTemplate } from "../../src/template/place";
import { prepareTemplate, type TemplateSlotTable } from "../../src/template/prepare";
import { EMPTY_CATALOG_RECORDS } from "./catalog-records";

const OPTIONS = { admitsVehicleSpecifier: () => true };
const ROW_TYPE = "{ amount: number; due: Date; paidAt: Date | null }";
const SOURCES: ProjectSource = [
  {
    path: "app/templates/format.ts",
    source: `import { hole } from "karst/templates";\n\nexport const formatRow = hole<(row: ${ROW_TYPE}) => string>("format");\n`,
  },
];
/** The same slot inside an inline `"use server"` function. */
const SERVER_SOURCE = {
  path: "app/templates/server-format.tsx",
  source: `import { hole } from "karst/templates";

export function ServerFormat() {
  return <button onClick={() => (async (amount: number) => {
    "use server";
    const format = hole<(amount: number) => string>("format");
    return format(amount);
  })(1)}>Go</button>;
}
`,
};
const PROJECT = normalizeProjectModulesSync([...SOURCES, SERVER_SOURCE], {
  catalogRecords: EMPTY_CATALOG_RECORDS,
  ...OPTIONS,
});
function tableOf(path: string, name: string): TemplateSlotTable {
  const prepared = prepareTemplate(
    PROJECT.files.find((file) => file.path === path)!,
    name,
  );
  if (!prepared.ok) throw new Error(`preparation refused: ${JSON.stringify(prepared)}`);
  return prepared.table;
}
const TABLE = tableOf(SOURCES[0]!.path, "formatRow");
export const SERVER_TABLE = tableOf(SERVER_SOURCE.path, "ServerFormat");

export function fillWith(
  source: string,
  profile?: InterpreterProfile,
  table = TABLE,
): TemplateFillResult {
  const lowered = lowerTemplateExpressionSourceV1(source);
  if (!lowered.ok) throw new Error(lowered.reason);
  return fillTemplate(
    table,
    { format: { kind: "expression", nf: lowered.nf } },
    {
      program: null,
      instanceKey: "a",
      modules: PROJECT.files,
      reservedNames: new Set(PROJECT.files.flatMap((file) => exportedValueNamesV1(file.nf))),
      ...(profile === undefined ? {} : { profile }),
    },
  );
}

/** Place the fill as a new module; the executor reports whether it trusted the operand. */
export function placedText(result: FilledTemplate): {
  readonly verification: string;
  readonly text: string;
} {
  const outcome = applyNfOperationsV1({
    catalogRecords: EMPTY_CATALOG_RECORDS,
    files: PROJECT.files,
    operations: placeFilledTemplate(result, { kind: "module", path: "app/format-row.ts" }),
  });
  if (outcome.kind !== "applied") throw new Error(`refused: ${JSON.stringify(outcome)}`);
  return { verification: outcome.verification, text: outcome.changed[0]!.text };
}

export const ROW = Object.freeze({
  amount: 1234.5,
  due: new Date(Date.UTC(2026, 9, 4, 12, 30)),
  paidAt: null,
});
export const PAID = Object.freeze({
  ...ROW,
  amount: 0.125,
  paidAt: new Date(Date.UTC(2026, 0, 2)),
});

export const CASES: readonly (readonly [string, string, string])[] = [
  ["(row) => row.amount.toFixed(2)", "1234.50", "0.13"],
  ["(row) => row.due.toISOString()", "2026-10-04T12:30:00.000Z", "2026-10-04T12:30:00.000Z"],
  [
    '(row) => (row.paidAt !== null && row.paidAt.toISOString()) || ""',
    "",
    "2026-01-02T00:00:00.000Z",
  ],
  [
    "(row) => (row.amount > 1000 && row.amount.toFixed(0)) || row.amount.toFixed(3)",
    "1235",
    "0.125",
  ],
];

export const LOCALE_CASES: readonly (readonly [string, (row: typeof PAID) => string])[] = [
  [
    '(row) => row.amount.toLocaleString(undefined, { style: "currency", currency: "EUR", minimumFractionDigits: 2 })',
    (row) =>
      row.amount.toLocaleString(undefined, {
        style: "currency",
        currency: "EUR",
        minimumFractionDigits: 2,
      }),
  ],
  [
    '(row) => row.due.toLocaleDateString(undefined, { dateStyle: "long", timeZone: "UTC" })',
    (row) => row.due.toLocaleDateString(undefined, { dateStyle: "long", timeZone: "UTC" }),
  ],
  [
    '(row) => (row.paidAt !== null && row.paidAt.toLocaleString(undefined, { dateStyle: "short", timeStyle: "short" })) || ""',
    (row) => row.paidAt.toLocaleString(undefined, { dateStyle: "short", timeStyle: "short" }),
  ],
];
