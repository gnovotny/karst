#!/usr/bin/env node
/**
 * Attribute a V8 `.cpuprofile` to named stages and work categories.
 *
 *   node tools/work-counters/profile-stages.mjs <profile.cpuprofile> [--top N]
 *
 * A sample belongs to the outermost stage function on its stack and to the innermost category
 * function on its stack (or `other`). Times are sampled CPU milliseconds on the profiled isolate.
 */
import { readFileSync } from "node:fs";

const STAGES = [
  ["server-artifact", /^addressedServerArtifactV1$/u],
  ["ui-seal", /^sealClientUiPlanV1$/u],
  ["ui-attach", /^serverOwnerWithUiPlanV1$/u],
  ["server-analysis", /^addressedServerAnalysisV1$/u],
  ["client-emit", /^emitPreparedClientRevisionClaimPartitionV1$/u],
  ["client-prepare", /^prepareClientRevisionClaimPartitionV1$/u],
  ["execution-presence", /^deriveApplicationExecutionPlan$/u],
];

/** Innermost match wins, so put specific categories before the broad ones they call into. */
const CATEGORIES = [
  [
    "hash",
    /^(hashCanonical\w*|canonicalDigestInto|jsCanonicalDigestInto|canonicalChunkDigestInto|blake3\w*|sha256\w*|compress\w*|digest|update|wasm-function\[\d+\])$/u,
  ],
  ["admit-preview", /^admitPreviewArtifact$/u],
  [
    "accepted-codec",
    /^(encodeAcceptedServerArtifact\w*|decodeAcceptedServerArtifact|encodeArtifact)$/u,
  ],
  // Interpreted code persists as units and NF records; a server successor carries both.
  [
    "interpreted-codec",
    /^(encodeNfUnitV1|decodeNfUnitV1|encodeNfRecordV1|decodeNfRecordV1|encodeNfSuccessorV1|decodeNfSuccessorV1)$/u,
  ],
  ["ui-artifact-encode", /^(encodeUiArtifactV1|encodeUiPlanV1)$/u],
  [
    "native-data-codec",
    /^(nativeSolidDataOperationsEntryBytesOf|encodeNativeSolidDataOperations|decodeNativeSolidDataOperations)$/u,
  ],
  [
    "canonical-json",
    /^(canonicalJson\w*|canonicalize\w*|stringifyCanonical\w*|encodeCanonical\w*)$/u,
  ],
  ["json", /^(stringify|parse|JSON\.stringify|JSON\.parse)$/u],
  ["base64", /^(base64\w*|\w*Base64\w*|btoa|atob|toString)$/u],
  ["route-build", /^buildArtifactWithCanonicalEntities$/u],
  ["server-graph", /^serverModuleGraph$/u],
  ["artifact-build", /^buildPartitionedVersionArtifact$/u],
  ["compile", /^(transformSync|parseSync|compile\w*|emit\w*)$/u],
  ["gc", /^\(garbage collector\)$/u],
];

const [file, ...rest] = process.argv.slice(2);
if (file === undefined) throw new Error("usage: profile-stages.mjs <profile.cpuprofile> [--top N]");
const top = rest[0] === "--top" ? Number(rest[1]) : 12;
const profile = JSON.parse(readFileSync(file, "utf8"));
const byId = new Map(profile.nodes.map((node) => [node.id, node]));
const parent = new Map();
for (const node of profile.nodes)
  for (const child of node.children ?? []) parent.set(child, node.id);

const stackCache = new Map();
function attribution(id) {
  const cached = stackCache.get(id);
  if (cached !== undefined) return cached;
  let stage = "outside-stages";
  let category;
  for (let at = id; at !== undefined; at = parent.get(at)) {
    const name = byId.get(at).callFrame.functionName;
    for (const [label, pattern] of STAGES) if (pattern.test(name)) stage = label;
    if (category === undefined)
      for (const [label, pattern] of CATEGORIES)
        if (pattern.test(name)) {
          category = label;
          break;
        }
  }
  const value = { stage, category: category ?? "other" };
  stackCache.set(id, value);
  return value;
}

const stages = new Map();
for (let index = 0; index < profile.samples.length; index++) {
  const id = profile.samples[index];
  const ms = (profile.timeDeltas[index] ?? 0) / 1000;
  const node = byId.get(id);
  const { stage, category } = attribution(id);
  const row = stages.get(stage) ?? { ms: 0, categories: new Map(), self: new Map() };
  row.ms += ms;
  row.categories.set(category, (row.categories.get(category) ?? 0) + ms);
  const frame = node.callFrame;
  const key = `${frame.functionName || "(anonymous)"} ${frame.url.split("/").slice(-2).join("/")}:${frame.lineNumber + 1}`;
  row.self.set(key, (row.self.get(key) ?? 0) + ms);
  stages.set(stage, row);
}

const fixed = (value) => +value.toFixed(1);
const sorted = (map, limit = Infinity) =>
  Object.fromEntries(
    [...map]
      .sort((a, b) => b[1] - a[1])
      .slice(0, limit)
      .map(([key, value]) => [key, fixed(value)]),
  );
process.stdout.write(
  `${JSON.stringify(
    {
      file,
      totalMs: fixed((profile.endTime - profile.startTime) / 1000),
      stages: Object.fromEntries(
        [...stages]
          .sort((a, b) => b[1].ms - a[1].ms)
          .map(([stage, row]) => [
            stage,
            {
              ms: fixed(row.ms),
              categories: sorted(row.categories),
              topSelf: sorted(row.self, top),
            },
          ]),
      ),
    },
    null,
    2,
  )}\n`,
);
