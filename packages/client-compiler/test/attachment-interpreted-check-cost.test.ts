/**
 * Interpreted attachment check cost (plan interpreted-attachment-bases, D8): the executor-dependent
 * part of a page's check (`checkAt`) at a new base with one attached program, interpreted against
 * ESM. At a new base the coordinator requalifies each entry (`requalifyAttachmentEntryV1`) against
 * that base's support; everything else in the check is the same for both executors. The ESM arm
 * answers from the base's compiled tables (built by the compile, answers indexed on first query);
 * the interpreted arm from a fresh `interpretedAttachmentSupportV1` over the client NF record, so
 * every answer and binding fact is computed in the timed region. Each sample uses fresh tables or
 * fresh NF nodes (copied outside the timed region), as a new base has, so no cache carries over.
 *
 * Measurement only; skipped unless `KARST_RECORD_MEASUREMENTS=1`. Environment:
 * `CHECK_COST_SAMPLES` (default 200), `CHECK_COST_WARMUP` (default 30), `CHECK_COST_OUTPUT`
 * (summary JSON, default the temporary directory).
 */
import { writeFileSync } from "node:fs";
import { loadavg, tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { CANONICAL_DIGEST_HEX_LENGTH } from "@karst/crypto";
import { NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";
import { normalizeProjectModules } from "@karst/nf-transform";
import type { AttachmentOperationV1, AuthoredSiteRef, SlotId } from "@karst/atlas";

import { deriveAuthenticatedAuthoredSiteRoster } from "../../authoring/src/authored-site-occurrences";
import { prepareApplicationClient } from "../src/compile/application-interpreter";
import { requalifyAttachmentEntryV1 } from "../src/compile/attachment-contract";
import type { AttachmentSupportTableV1 } from "../src/compile/attachment-hooks";
import {
  attachmentSupportFromTablesV1,
  type AttachmentSupportV1,
} from "../src/compile/attachment-support";
import { clientInputForRevision } from "../src/compile/client-input";
import { emitRevision } from "../src/compile/emit-revision";
import {
  interpretedAttachmentSupportV1,
  type InterpretedAttachmentUnitV1,
} from "../src/compile/interpreted-attachment-support";
import {
  frozenClientLibraryFixture,
  frozenEcosystemModuleFixture,
} from "./frozen-client-library-fixture";

const ENABLED = process.env.KARST_RECORD_MEASUREMENTS === "1";
const SAMPLES = Number(process.env.CHECK_COST_SAMPLES ?? 200);
const WARMUP = Number(process.env.CHECK_COST_WARMUP ?? 30);
const MAIN = "app/main.tsx";

/** The attachment cost reference base (`attachment-promotion-cost.test.ts`), with an entry. */
const SOURCE = `import { createSignal, For } from "solid-js";
function OrderRow(props: { row: string }) {
  const [editing, setEditing] = createSignal(false);
  const verb = "Delete";
  return <li data-row={props.row}><em class="state">{editing() ? "editing" : "idle"}</em><button class="edit" onClick={() => setEditing(!editing())}>Edit</button></li>;
}
export function OrdersTable(props: { rows: string[] }) {
  return <section><h1>Orders 0</h1><ul id="orders"><For each={props.rows}>{(row) => <OrderRow row={row} />}</For></ul></section>;
}
export function App() { return <main><OrdersTable rows={["Lamp", "Desk", "Chair"]} /></main>; }
`;

const median = (values: readonly number[]): number => {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
};

describe.skipIf(!ENABLED)("interpreted attachment check cost", () => {
  it("measures requalification at a new base, interpreted against ESM", async () => {
    const project = await normalizeProjectModules([{ path: MAIN, source: SOURCE }], {
      catalogRecords: NO_CATALOG_RECORDS_V1,
      admitsVehicleSpecifier: () => true,
    });
    const roster = deriveAuthenticatedAuthoredSiteRoster(project, {
      sessionId: "check-cost",
      walEpoch: "epoch",
      seq: 0,
      projectId: `npr2_b3:${"1".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
    });
    const prepared = prepareApplicationClient({
      project,
      defaults: {
        defaultExecutor: { client: "interpreter", server: "interpreter" },
        interpreterProfile: "relaxed",
        attachmentHooks: true,
      },
      ssr: false,
      entry: `${MAIN}#App`,
      installedLibraryIdOf: (specifier: string) => `b3:lib-${specifier}`,
      transport: { declarations: [], fileRemaps: new Map(), authoredSiteRoster: roster } as never,
    })!;
    const library = await frozenClientLibraryFixture();
    const ecosystem = await frozenEcosystemModuleFixture();
    const output = await emitRevision(
      clientInputForRevision({
        routing: undefined,
        project,
        projectId: "check-cost",
        authoredSiteRoster: roster,
        attachmentHooks: true,
      }),
      Object.assign(async () => ecosystem, { library }),
    );
    const tables = output.attachmentSupport! as ReadonlyMap<SlotId, AttachmentSupportTableV1>;

    // The attached program: an insert after and a handler replacement at the row's Edit button,
    // reading `props`, `verb` and `editing`, derived at this base.
    const button = roster.rows.find(
      (row) =>
        row.kind === "element" &&
        row.head.kind === "intrinsic" &&
        row.head.tag === "button" &&
        row.ref.container.kind === "declaration",
    )!.ref as AuthoredSiteRef;
    const base = attachmentSupportFromTablesV1(tables);
    const scope = base.scope(button)!;
    const dependencies = ["editing", "props", "verb"].map((name) => {
      const fact = scope.find((row) => row.name === name)!;
      return { binding: { site: fact.site!, name }, kind: fact.kind, uses: ["read" as const] };
    });
    const common = {
      priority: 0,
      anchor: button,
      entry: { modulePath: "karst-programs/p/Row.tsx", exportName: "Row" },
      dependencies,
    };
    const operations: AttachmentOperationV1[] = [
      { ...common, operationId: "after", kind: "insert-after", placement: "parent-tail" },
      { ...common, operationId: "edit", kind: "replace-handler", event: "onClick" },
    ];
    const previousBindings = scope
      .filter((row) => ["editing", "props", "verb"].includes(row.name))
      .map((row) => ({ site: row.site!, name: row.name, position: row.position }));
    const correspondence = {
      authoredSites: roster.rows.map((row) => ({
        kind: "preserve" as const,
        previous: row.ref,
        next: row.ref,
      })),
    };
    const check = (support: AttachmentSupportV1) =>
      requalifyAttachmentEntryV1({
        programId: "p",
        operations,
        support,
        correspondence,
        previousBindings,
      });

    // A new base: new table objects (ESM) or new NF nodes (interpreted).
    const freshTables = () => structuredClone(tables);
    const freshUnits = () =>
      new Map<string, InterpretedAttachmentUnitV1>(
        [...prepared.units].map(([path, unit]) => [
          path,
          {
            unit: {
              body: unit.unit.body,
              imports: unit.unit.imports,
              sites: structuredClone(unit.unit.sites),
            },
            node: structuredClone(unit.node),
          },
        ]),
      );
    const arms = {
      esm: () => {
        const input = freshTables();
        return () => check(attachmentSupportFromTablesV1(input));
      },
      interpreted: () => {
        const input = freshUnits();
        return () => check(interpretedAttachmentSupportV1(input));
      },
    };
    for (const arm of Object.values(arms)) expect(arm()()).toMatchObject({ kind: "requalified" });
    expect(arms.interpreted()()).toEqual(arms.esm()());

    const samples = { esm: [] as number[], interpreted: [] as number[] };
    const cpu = { esm: [] as number[], interpreted: [] as number[] };
    const load = { before: loadavg(), after: [] as number[] };
    for (let index = 0; index < WARMUP + SAMPLES; index += 1) {
      const order =
        index % 2 === 0 ? (["esm", "interpreted"] as const) : (["interpreted", "esm"] as const);
      for (const name of order) {
        const run = arms[name]();
        const startCpu = process.cpuUsage();
        const start = performance.now();
        run();
        const wall = performance.now() - start;
        const used = process.cpuUsage(startCpu);
        if (index < WARMUP) continue;
        samples[name].push(wall * 1000);
        cpu[name].push(used.user + used.system);
      }
    }
    load.after = loadavg();
    const summary = {
      samples: SAMPLES,
      warmup: WARMUP,
      loadavg: load,
      wallUs: { esm: median(samples.esm), interpreted: median(samples.interpreted) },
      wallUsMin: { esm: Math.min(...samples.esm), interpreted: Math.min(...samples.interpreted) },
      cpuUs: { esm: median(cpu.esm), interpreted: median(cpu.interpreted) },
    };
    const file = join(process.env.CHECK_COST_OUTPUT ?? tmpdir(), "attachment-check-cost.json");
    writeFileSync(file, `${JSON.stringify(summary, null, 2)}\n`);
    console.log(JSON.stringify(summary));
  }, 600_000);
});
