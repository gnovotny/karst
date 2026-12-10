import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { normalizeProjectModules, printTopLevelDeclWithSites } from "@karst/nf-transform";
import {
  declarationLocalNames,
  HOIST_EXCLUSIONS,
  type DeclNode,
  NO_CATALOG_RECORDS_V1,
} from "@karst/nf-core";
import { describe, expect, it } from "vitest";

import { CLIENT_INJECTED_BINDINGS, clientInputForRevision } from "../src";
import { nfIdTableOf } from "../src/compile/declaration-job";
import {
  CLIENT_ATTACHMENT_BINDING,
  CLIENT_SIGNAL_ORIGIN_BINDING,
  CLIENT_TRACKING_BINDING,
  MANAGED_QUERY_FACTORIES_BINDING,
} from "../src/compile/contracts";
import { pickOccupiedLocal } from "../src/compile/occupancy";
import { SINGLE_SOURCE_PRINT_SPECIFIERS } from "@karst/nf-transform";

const HERE = dirname(fileURLToPath(import.meta.url));

/**
 * Injected bindings a chunk receives only when it uses them, so a module
 * without managed reads or native signal origins keeps its exact bytes.
 */
const CONDITIONAL_CLIENT_BINDINGS: readonly string[] = [
  CLIENT_SIGNAL_ORIGIN_BINDING,
  MANAGED_QUERY_FACTORIES_BINDING,
  CLIENT_ATTACHMENT_BINDING,
  CLIENT_TRACKING_BINDING,
];

function listedStrings(source: string, constName: string): string[] {
  const match = source.match(new RegExp(`const ${constName} = \\[([^\\]]+)\\]`));
  if (match === null) throw new Error(`no ${constName} list in source`);
  return [...match[1]!.matchAll(/"([^"]+)"/g)].map((m) => m[1]!);
}

describe("identity census mechanisms", () => {
  it("the two universal CLIENT_METHODS lists match the unconditional injected bindings", () => {
    const identitySource = readFileSync(join(HERE, "../src/compile/identity-transform.ts"), "utf8");
    const mergeSource = readFileSync(join(HERE, "../src/compile/merge-job.ts"), "utf8");
    const ident = listedStrings(identitySource, "CLIENT_METHODS");
    const merge = listedStrings(mergeSource, "CLIENT_METHODS");
    const expected = CLIENT_INJECTED_BINDINGS.filter(
      (name) => name !== "client" && !CONDITIONAL_CLIENT_BINDINGS.includes(name),
    );
    expect(ident).toEqual(expected);
    expect(merge).toEqual(expected);
  });

  it.each(["", 'import { createSignal } from "solid-js";\n'])(
    "nfIdOf retains exact printer starts after the import prefix %j",
    async (prefix) => {
      const project = await normalizeProjectModules(
        [
          {
            path: "app/main.tsx",
            source: `${prefix}export function App(props: {}) { return <div>ok</div>; }\n`,
          },
        ],
        { catalogRecords: NO_CATALOG_RECORDS_V1, admitsVehicleSpecifier: () => true },
      );
      const app = project.files[0]!.nf.children.find((node) => node.kind === "ComponentDecl")!;
      const printed = printTopLevelDeclWithSites(app, undefined, SINGLE_SOURCE_PRINT_SPECIFIERS);
      const input = clientInputForRevision({ routing: undefined, project, projectId: "todo" })!;
      const declaration = input.declarations.find((item) => item.source.endsWith(printed.text))!;
      expect(declaration).toBeDefined();
      const prefixLength = declaration.source.length - printed.text.length;
      const lineShift = declaration.source.slice(0, prefixLength).split("\n").length - 1;
      const expected = printed.nfIdRecords.map((record) => ({
        ...record,
        startLine: record.startLine + lineShift,
      }));
      expect(expected.length).toBeGreaterThan(0);
      expect(nfIdTableOf(declaration.nfIdOf)).toEqual(expected);
      for (const record of expected) {
        expect(declaration.nfIdOf(record.startLine, record.startColumn)).toEqual(record);
      }
      expect(declaration.nfIdOf(declaration.source.split("\n").length + 1, 1)).toBeUndefined();
    },
  );

  it("native data leaves retain their binding names without legacy hoist exclusions", () => {
    for (const kind of [
      "CoreActionDecl",
      "RouterClientActionDecl",
      "RouterServerActionDecl",
      "RouterClientQueryDecl",
      "RouterServerQueryDecl",
    ] as const) {
      const names = declarationLocalNames({
        kind,
        id: `probe-${kind}`,
        atoms: [`${kind}:0`],
        children: [
          {
            kind: "Call",
            id: `call-${kind}`,
            atoms: [],
            children: [
              { kind: "Ident", id: `head-${kind}`, atoms: ["native"], children: [] },
              { kind: "Missing", id: `type-args-${kind}`, atoms: [], children: [] },
            ],
          },
          { kind: "Missing", id: `options-${kind}`, atoms: [], children: [] },
        ],
      } as DeclNode);
      expect(names, kind).toEqual([`${kind}:0`]);
      expect(HOIST_EXCLUSIONS[kind], kind).toBeUndefined();
    }
  });

  it("pickOccupiedLocal does not return a taken preferred", () => {
    expect(pickOccupiedLocal(new Set(["foo"]), "foo")).not.toBe("foo");
    expect(pickOccupiedLocal(new Set(["_$signalFor$deadbeef"]), "_$signalFor$deadbeef")).not.toBe(
      "_$signalFor$deadbeef",
    );
  });
});
