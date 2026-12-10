/**
 * Speed gate of interpreted attachment bases: the median per-declaration time
 * of the NF binding-fact pass (`attachmentDeclarationFactsV1`) against the Babel fact computation
 * the identity transform runs for the same declaration, in one process.
 *
 * The Babel side is the work the NF facts replaced in the transform: the snapshot of every
 * non-program scope (a `Scopable` traversal and `factOf` per binding) plus the host assembly walk,
 * as `attachment-babel-facts.ts` keeps them. The parse and the program scope crawl stay in the
 * transform either way and are excluded. The NF side is the whole pass
 * from the printed NF node; `moduleBindingsV1` is cached per module there as here.
 *
 * Opt-in: runs only under `KARST_RECORD_MEASUREMENTS=1` and prints its numbers; the receipt is
 * written by hand.
 */
import { describe, expect, it } from "vitest";
import { loadavg } from "node:os";
import { CANONICAL_DIGEST_HEX_LENGTH } from "@karst/crypto";
import { deriveAuthenticatedAuthoredSiteRoster } from "../../authoring/src/authored-site-occurrences";
import {
  deriveProject,
  normalizedSourceFileForDerivedV1,
} from "../../authoring/src/project-derive";
import {
  clientAttachmentHostBindingsV1,
  clientInputForRevision,
} from "../src/compile/client-input";
import { babelAttachmentFactsV1 } from "./attachment-babel-facts";
import { ATTACHMENT_FACT_CORPUS } from "./attachment-fact-corpus";

const ENABLED = process.env.KARST_RECORD_MEASUREMENTS === "1";
const SAMPLES = Number(process.env.ATTACHMENT_FACT_SAMPLES ?? 41);
const BATCH = Number(process.env.ATTACHMENT_FACT_BATCH ?? 20);

type Row = Parameters<typeof clientAttachmentHostBindingsV1>[0];

const HEAD = Object.freeze({
  sessionId: "attachment-binding-facts-cost",
  walEpoch: "t03",
  seq: 0,
  projectId: `npr2_b3:${"1".repeat(CANONICAL_DIGEST_HEX_LENGTH)}`,
});

async function rowsOf(sources: readonly { path: string; source: string }[]): Promise<Row[]> {
  const derived = await deriveProject(sources, {
    routing: undefined,
    artifactPins: { programId: "attachment-binding-facts-cost", activationId: "t03" },
  });
  const project = {
    files: derived.files.map(normalizedSourceFileForDerivedV1),
    autofixCount: 0,
    rewrites: [],
    classDegrades: [],
  };
  const input = clientInputForRevision({
    routing: undefined,
    project,
    projectId: "attachment-binding-facts-cost",
    authoredSiteRoster: deriveAuthenticatedAuthoredSiteRoster(project, HEAD),
    attachmentHooks: true,
    ...(derived.nativeServerReferences === undefined
      ? {}
      : { admittedServerReferences: derived.nativeServerReferences }),
  });
  return input.declarations.filter(
    (row) =>
      row.placement !== "scope" &&
      row.placement !== "initializer" &&
      row.authoredSites !== undefined &&
      clientAttachmentHostBindingsV1(row) !== undefined,
  );
}

const median = (values: readonly number[]): number => {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
};

/** Microseconds per call: wall and CPU, one sample of `BATCH` calls. */
function sample(run: () => unknown): { wall: number; cpu: number } {
  const cpu = process.cpuUsage();
  const start = performance.now();
  for (let i = 0; i < BATCH; i += 1) run();
  const wall = ((performance.now() - start) * 1000) / BATCH;
  const used = process.cpuUsage(cpu);
  return { wall, cpu: (used.user + used.system) / BATCH };
}

describe.skipIf(!ENABLED)("attachment binding facts cost", () => {
  it("measures the NF pass against the Babel fact computation per declaration", async () => {
    const loadBefore = loadavg();
    const rows: { name: string; row: Row }[] = [];
    for (const [name, sources] of Object.entries(ATTACHMENT_FACT_CORPUS)) {
      for (const row of await rowsOf(sources)) rows.push({ name, row });
    }
    const results = rows.map(({ name, row }) => {
      const babel = babelAttachmentFactsV1(row);
      const nf = () => clientAttachmentHostBindingsV1(row);
      // Both arms compute the same facts.
      const nfHosts = nf()!;
      expect(nfHosts, row.def).toEqual(babel());
      for (let i = 0; i < 20; i += 1) {
        babel();
        nf();
      }
      const babelSamples: { wall: number; cpu: number }[] = [];
      const nfSamples: { wall: number; cpu: number }[] = [];
      for (let i = 0; i < SAMPLES; i += 1) {
        babelSamples.push(sample(babel));
        nfSamples.push(sample(nf));
      }
      return {
        name,
        def: row.def,
        hosts: nfHosts.length,
        babelWall: median(babelSamples.map((s) => s.wall)),
        babelCpu: median(babelSamples.map((s) => s.cpu)),
        nfWall: median(nfSamples.map((s) => s.wall)),
        nfCpu: median(nfSamples.map((s) => s.cpu)),
      };
    });
    const loadAfter = loadavg();
    const babelWall = median(results.map((r) => r.babelWall));
    const nfWall = median(results.map((r) => r.nfWall));
    const babelCpu = median(results.map((r) => r.babelCpu));
    const nfCpu = median(results.map((r) => r.nfCpu));
    const ratios = results.map((r) => r.nfWall / r.babelWall);
    console.log(
      JSON.stringify(
        {
          loadBefore,
          loadAfter,
          declarations: results.length,
          samples: SAMPLES,
          batch: BATCH,
          medianMicros: { babelWall, nfWall, babelCpu, nfCpu },
          ratioOfMedians: { wall: nfWall / babelWall, cpu: nfCpu / babelCpu },
          perDeclarationRatio: { median: median(ratios), max: Math.max(...ratios) },
          rows: results.map((r) => ({
            def: `${r.name}: ${r.def}`,
            hosts: r.hosts,
            babelWall: Number(r.babelWall.toFixed(2)),
            nfWall: Number(r.nfWall.toFixed(2)),
            babelCpu: Number(r.babelCpu.toFixed(2)),
            nfCpu: Number(r.nfCpu.toFixed(2)),
          })),
        },
        null,
        2,
      ),
    );
  }, 600_000);
});
