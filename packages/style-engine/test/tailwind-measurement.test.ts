import { channel } from "node:diagnostics_channel";
import { expect, test } from "vitest";
import { hashCanonicalId } from "@karst/crypto";
import { normalizeProjectModules } from "@karst/nf-transform";
import { createColdStyleProvider } from "../src/cold-style-provider";
import {
  buildColdStyleCorpus,
  createPinnedColdStyleRuntime,
  EMPTY_COLD_STYLE_ADMITTED_MANIFEST,
} from "../src/cold-style-runtime";
import { styleCompileNativeAuthority } from "./native-fixture";
import { CATALOG_CANDIDATE_STYLE_CONTRACT } from "../src/catalog-style-contract-value";
import { NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";

// Observe the real pinned compiler, with the same input through a fresh unobserved runtime.
// Timing must remain outside artifact identity and name the exact compile input.
test("reports Tailwind completion without changing compiled CSS or artifact identity", async () => {
  const source = 'const App = <div class="w-[137px]">x</div>;';
  const bytes = new TextEncoder();
  const modules = (
    await normalizeProjectModules([{ path: "src/app.tsx", source }], {
      catalogRecords: NO_CATALOG_RECORDS_V1,
    })
  ).files;
  const native = styleCompileNativeAuthority();
  const admitted = EMPTY_COLD_STYLE_ADMITTED_MANIFEST;
  const built = await buildColdStyleCorpus({
    catalogContract: CATALOG_CANDIDATE_STYLE_CONTRACT,
    sourceFiles: [
      { path: "src/app.tsx", kind: "module", bytes: bytes.encode(source) },
      {
        path: "styles/app.css",
        kind: "stylesheet",
        bytes: bytes.encode('@import "tailwindcss";\n'),
      },
    ],
    selectedCssPaths: ["styles/app.css"],
    modules,
    assets: [],
    candidateDiscovery: "nf",
    provenance: { origin: "session", generationTier: "workspace-author" },
    native,
    admitted,
  });
  if (built.kind !== "selected") throw new Error(JSON.stringify(built));
  const prepare = () =>
    createColdStyleProvider({
      ...createPinnedColdStyleRuntime({
        catalogContract: CATALOG_CANDIDATE_STYLE_CONTRACT,
        native,
        admitted,
      }),
      loadAccepted: async () => {
        throw new Error("opening must not load an accepted occurrence");
      },
    }).prepare(
      {
        kind: "opening",
        corpus: built.corpus,
        normalizedProjectRevisionId: hashCanonicalId("npr2_b3:", bytes.encode(source)),
      },
      new AbortController().signal,
    );
  const unobserved = await prepare();
  const events: unknown[] = [];
  const timing = channel("karst.style.tailwind.measurement.v1");
  const observe = (event: unknown) => {
    events.push(event);
  };
  timing.subscribe(observe);
  let observed;
  try {
    observed = await prepare();
  } finally {
    timing.unsubscribe(observe);
  }
  if (unobserved.kind !== "prepared" || observed.kind !== "prepared") {
    throw new Error(JSON.stringify({ unobserved, observed }));
  }
  expect(observed.value.material.artifact).toEqual(unobserved.value.material.artifact);
  expect(new TextDecoder().decode(observed.value.material.artifact.css.bytes)).toContain("137px");
  expect(events).toEqual([
    expect.objectContaining({
      kind: "tailwind-build-complete",
      purpose: "full-reset",
      compileInputId: observed.value.material.compileInput.compileInputId,
      elapsedMs: expect.any(Number),
      completedWallMs: expect.any(Number),
    }),
  ]);
  const event = events[0] as { elapsedMs: number; completedWallMs: number };
  expect(event.elapsedMs).toBeGreaterThanOrEqual(0);
  expect(event.completedWallMs).toBeLessThanOrEqual(Date.now());
});
