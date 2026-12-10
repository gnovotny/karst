#!/usr/bin/env node

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  PRODUCTION_SOURCE_PATHS,
  REGISTRY_SOURCE,
  NAME_MAX_LENGTH,
  diagnosticCoverageFailures,
  loadRegistry,
  registryFacts,
  registryKeyFailures,
  registryShapeFailures,
  fixLineFailures,
  repairMetadataFailures,
  scanRepairMetadata,
  scrapeValueCodes,
  servedRegistryReachabilityFailures,
  scanFaultEmitterClasses,
  scanFaultSites,
  codeConstantFailures,
  faultAxisFailures,
  grepCodes,
} from "./lint-diagnostics.mjs";

// The live registry, read the way the lint reads it.
const liveRegistry = await loadRegistry();
const liveFacts = registryFacts(liveRegistry);
assert.ok(liveFacts.minted.size > 500, "the live registry is read, not empty");
assert.ok(liveRegistry.storageCodes.size > 10, "the blob storage codes are read");
for (const code of [
  "KST_EXECUTION_PROFILE_UNSUPPORTED",
  "KST_ADMISSION_ARTIFACT_MISMATCH",
  "KST_CALLABLE_HANDLE_INVALID",
  "KST_WORKER_TARGET_UNAVAILABLE",
]) {
  assert.equal(liveFacts.minted.has(code), true, `${code} must be registered`);
}
assert.equal(
  liveFacts.repairIds.has(liveRegistry.diagnostics.KST_CALLABLE_HANDLE_INVALID.repairId),
  true,
);
assert.deepEqual(registryShapeFailures(liveRegistry.diagnostics, liveRegistry.storageCodes), []);
assert.deepEqual(registryKeyFailures(liveRegistry), []);

// (j) Registry keys: the name form, served code, and a duplicate the loaded object cannot show.
const tooLong = `KST_${"A".repeat(NAME_MAX_LENGTH - 3)}`;
const keyed = registryKeyFailures({
  diagnostics: {
    KST_TEST_A: {},
    kst_test_b: {},
    KST_: {},
    KST_1_LEADING_DIGIT: {},
    [`KST_${"A".repeat(NAME_MAX_LENGTH - 4)}`]: {},
    [tooLong]: {},
  },
  served: {
    KST_TEST_A: { code: "KST_TEST_A" },
    KST_STYLE_DEPENDENCY_MISSING: { code: "KST_STYLE_IMPORT_CYCLE" },
  },
  source: '  KST_TEST_A: { fault: "user" },\n  KST_TEST_A: { fault: "system" },\n',
});
assert.equal(keyed.length, 6, keyed.join("\n"));
assert.match(keyed[0], /"kst_test_b" is not a code name/);
assert.match(keyed[1], /"KST_" is not a code name/);
assert.match(keyed[2], /"KST_1_LEADING_DIGIT" is not a code name/);
assert.match(keyed[3], new RegExp(`"${tooLong}" is not a code name`));
assert.match(keyed[4], /"KST_STYLE_DEPENDENCY_MISSING" carries code "KST_STYLE_IMPORT_CYCLE"/);
assert.match(keyed[5], /KST_TEST_A is written twice/);

/** A synthetic registry for one check. */
const facts = (diagnostics) =>
  registryFacts({
    diagnostics,
    repairIds: ["refresh-stylesheet", "report-system-fault"],
  });

const censusRoot = mkdtempSync(join(tmpdir(), "lint-diagnostics-untracked-"));
try {
  mkdirSync(join(censusRoot, "packages/example/src"), { recursive: true });
  execFileSync("git", ["init", "-q"], { cwd: censusRoot });
  writeFileSync(join(censusRoot, ".gitignore"), "packages/example/src/ignored.ts\n");
  writeFileSync(
    join(censusRoot, "packages/example/src/tracked.ts"),
    'throw new Error("KST_TEST_TRACKED");\n' +
      "// KST_TEST_IN_COMMENT is prose, not an emission\n" +
      'type Code = "KST_TEST_IN_TYPE" | `KST_TEST_IN_TEMPLATE_TYPE${string}`;\n' +
      'export const KST_TEST_EXPORTED = code("computed");\n' +
      "const KST_TEST_LOCAL = code();\n",
  );
  writeFileSync(join(censusRoot, "packages/example/src/notes.md"), "KST_TEST_IN_MARKDOWN\n");
  execFileSync(
    "git",
    ["add", ".gitignore", "packages/example/src/tracked.ts", "packages/example/src/notes.md"],
    { cwd: censusRoot },
  );
  writeFileSync(
    join(censusRoot, "packages/example/src/untracked.ts"),
    'throw new Error("KST_TEST_UNTRACKED: message text");\n',
  );
  writeFileSync(
    join(censusRoot, "packages/example/src/ignored.ts"),
    'throw new Error("KST_TEST_IGNORED");\n',
  );

  assert.deepEqual([...grepCodes(["packages/*/src/**"], censusRoot)].sort(), [
    "KST_TEST_EXPORTED",
    "KST_TEST_TRACKED",
    "KST_TEST_UNTRACKED",
  ]);
  mkdirSync(join(censusRoot, "tools/source-watch"), { recursive: true });
  writeFileSync(
    join(censusRoot, "tools/source-watch/supervisor.mjs"),
    "console.error(`KST_SWAP_BUILD_FAILED swap build failed (${phase})`);\n" +
      "console.error(`KST_RESTART_STARTED restart started: ${path}`);\n",
  );
  mkdirSync(join(censusRoot, "scripts"));
  writeFileSync(
    join(censusRoot, "scripts/source-watch.test.mjs"),
    "assert.match(output, /KST_TEST_IN_TEST/);\n",
  );
  assert.deepEqual(
    [...grepCodes(PRODUCTION_SOURCE_PATHS, censusRoot)].sort(),
    [
      "KST_RESTART_STARTED",
      "KST_SWAP_BUILD_FAILED",
      "KST_TEST_EXPORTED",
      "KST_TEST_TRACKED",
      "KST_TEST_UNTRACKED",
    ],
    "the production census includes source-watch emitters without counting test fixtures",
  );
  mkdirSync(join(censusRoot, "packages/authoring-surface/src/registry"), { recursive: true });
  writeFileSync(
    join(censusRoot, REGISTRY_SOURCE),
    'const row = { meaning: "see KST_TEST_IN_REGISTRY" };\n',
  );
  writeFileSync(
    join(censusRoot, "packages/example/src/mirror.gen.ts"),
    'export const X = "KST_TEST_IN_MIRROR";\n',
  );
  assert.deepEqual(
    [...grepCodes(["packages/*/src/**"], censusRoot)].sort(),
    ["KST_TEST_EXPORTED", "KST_TEST_TRACKED", "KST_TEST_UNTRACKED"],
    "the registry module and generated mirrors are not emitters",
  );
} finally {
  rmSync(censusRoot, { recursive: true, force: true });
}

// A name in a literal's text counts wherever it sits in the text; a near miss of the grammar and a
// name that runs into more identifier characters do not.
assert.deepEqual(
  [
    ...scrapeValueCodes(
      "const a = `${phase} KST_TEST_IN_TEMPLATE (${path})`;\n" +
        'const b = { code: "KST_TEST_A", message: "KST_TEST_A: refused, not KST_TEST_B" };\n' +
        'const c = ["kst_test_lower", "KST_", "KST-TEST", "KST_Test", "KST_TEST_ABc", "XKST_TEST"];\n' +
        "function f(code: `KST_${string}`) { return code; }\n",
    ),
  ].sort(),
  ["KST_TEST_A", "KST_TEST_B", "KST_TEST_IN_TEMPLATE"],
);

const repairFacts = facts({
  KST_TEST_A: { fault: "user", repairId: "refresh-stylesheet", meaning: "stale" },
});
const repairIds = repairFacts.repairIds;
const authoringTools = new Set(["list_authored_objects"]);
const codeRepairIds = repairFacts.codeRepairIds;
assert.deepEqual(
  repairMetadataFailures(
    repairIds,
    authoringTools,
    scanRepairMetadata(`
      return {
        code: "KST_TEST_A",
        repair: {
          id: "refresh-stylesheet",
          params: { tool: "list_authored_objects", snapshot },
        },
      };
    `),
    codeRepairIds,
  ),
  [],
);

const ghostRepair = repairMetadataFailures(
  repairIds,
  authoringTools,
  scanRepairMetadata(`repair: { id: "refresh-read-set", params: { nodes } }`),
  codeRepairIds,
);
assert.equal(ghostRepair.length, 1);
assert.match(ghostRepair[0], /unregistered repair id refresh-read-set/);

const ghostTool = repairMetadataFailures(
  repairIds,
  authoringTools,
  scanRepairMetadata(`
    repair: {
      id: "refresh-stylesheet",
      params: { tool: "graph_query", snapshot },
    }
  `),
  codeRepairIds,
);
assert.equal(ghostTool.length, 1);
assert.match(ghostTool[0], /unserved authoring tool graph_query/);

const wrongCodeRepair = repairMetadataFailures(
  new Set([...repairIds, "fix-project-change"]),
  authoringTools,
  scanRepairMetadata(`
    const diagnostic = {
      code: "KST_TEST_A",
      repair: { id: "fix-project-change" },
    };
  `),
  codeRepairIds,
);
assert.equal(wrongCodeRepair.length, 1);
assert.match(wrongCodeRepair[0], /KST_TEST_A emits repair id fix-project-change absent/);

const unregisteredEmitter = diagnosticCoverageFailures({
  minted: new Set(["KST_TEST_A"]),
  emittedPackages: new Set(["KST_TEST_A", "KST_TEST_UNKNOWN"]),
});
assert.equal(unregisteredEmitter.failures.length, 1);
assert.match(unregisteredEmitter.failures[0], /KST_TEST_UNKNOWN.*unregistered/);

const servedWithoutEmitter = servedRegistryReachabilityFailures({
  minted: new Set(["KST_TEST_A", "KST_TEST_SILENT"]),
  emittedReal: new Set(["KST_TEST_A"]),
});
assert.equal(servedWithoutEmitter.length, 1);
assert.match(servedWithoutEmitter[0], /KST_TEST_SILENT.*reachable non-generated emitter/);

// (l) Row shape: every blob storage code states `requires`; only a `system` row is marked `retry`;
// a `notice` row carries neither `retry` nor `fix`.
const teaching = registryShapeFailures(
  {
    KST_STORAGE_QUOTA_EXCEEDED: {
      fault: "user",
      repairId: null,
      requires: "storageEnabled",
      meaning: "gated",
    },
    KST_UPLOAD_CONTENT_TYPE_NOT_ALLOWED: {
      fault: "user",
      repairId: null,
      requires: null,
      meaning: "taught at every posture",
    },
    KST_UPLOAD_DANGEROUS_CONTENT: { fault: "user", repairId: null, meaning: "undisposed" },
    KST_PARSE_ERROR: { fault: "user", repairId: null, meaning: "not a storage code" },
    KST_UNSUPPORTED_SOURCE_FORM: {
      fault: "user",
      repairId: null,
      topic: "solid",
      meaning: "topic without repair",
    },
    KST_DELIVERY_PENDING: { fault: "system", repairId: null, retry: true, meaning: "retries" },
    KST_TYPE_ERROR: { fault: "user", repairId: null, retry: true, meaning: "user retry" },
    KST_CLIENT_STATE_RESET: { fault: "user", repairId: null, notice: true, meaning: "notice" },
    KST_RESTART_STARTED: {
      fault: "user",
      repairId: null,
      notice: true,
      fix: "Restart.",
      meaning: "notice with a fix",
    },
    KST_SSR_ACTIVATION_PENDING: {
      fault: "system",
      repairId: null,
      notice: true,
      retry: true,
      meaning: "notice that retries",
    },
  },
  new Set([
    "KST_STORAGE_QUOTA_EXCEEDED",
    "KST_UPLOAD_CONTENT_TYPE_NOT_ALLOWED",
    "KST_UPLOAD_DANGEROUS_CONTENT",
  ]),
);
assert.equal(teaching.length, 5, teaching.join("\n"));
assert.match(teaching[0], /KST_UPLOAD_DANGEROUS_CONTENT states no `requires`/);
assert.match(teaching[1], /KST_UNSUPPORTED_SOURCE_FORM routes to topic/);
assert.match(teaching[2], /KST_TYPE_ERROR is a `user` row marked `retry`/);
assert.match(teaching[3], /KST_RESTART_STARTED is a `notice` row with a `fix`/);
assert.match(teaching[4], /KST_SSR_ACTIVATION_PENDING is a `notice` row with a `retry`/);

// (m) Fix line: a `user` row states its fix; a `system` row and a `notice` row need none.
const fixLines = fixLineFailures({
  KST_LINK_PATH_UNROUTED: { fault: "user", repairId: null, notice: true, meaning: "notice" },
  KST_PARSE_ERROR: { fault: "user", repairId: null, fix: "Fix the syntax.", meaning: "has a fix" },
  KST_TYPE_ERROR: { fault: "user", repairId: null, meaning: "no fix" },
  KST_UNRESOLVED_IDENTIFIER: { fault: "user", repairId: null, fix: "  ", meaning: "blank fix" },
  KST_INTERNAL_FAULT: { fault: "system", repairId: null, meaning: "system rows need none" },
});
assert.deepEqual(fixLines, [
  "(m) KST_TYPE_ERROR is a `user` row with no `fix`",
  "(m) KST_UNRESOLVED_IDENTIFIER is a `user` row with no `fix`",
]);

// ---------------------------------------------------------------------------
// Fault-axis agreement (#933). The registry owns the axis; an emit site that
// stamps a different one sends the authoring model to the wrong repair.
// ---------------------------------------------------------------------------

const { codeFaults } = facts({
  KST_UNCAUGHT_REACTIVE_ERROR: {
    fault: "user",
    repairId: "refresh-stylesheet",
    meaning: "Unclaimed reactive error",
    repairNotes: "· alt `report-system-fault`",
  },
  KST_REQUIRED_FIELD_MISSING: {
    fault: "system",
    repairId: "report-system-fault",
    meaning: "Write set refused",
  },
  KST_PARSE_ERROR: {
    fault: "user",
    repairId: "refresh-stylesheet",
    meaning: "Source does not parse",
  },
});
// A row admits its column axis, and a SECOND `system` arm exactly when its repair cell
// offers `report-system-fault` — the one marker the three multi-arm rows share, since
// their prose spells the second arm three different ways. KST_UNCAUGHT_REACTIVE_ERROR is such a row
// (user and system); KST_PARSE_ERROR admits only user and KST_REQUIRED_FIELD_MISSING only system.
assert.deepEqual([...codeFaults.get("KST_UNCAUGHT_REACTIVE_ERROR")].sort(), ["system", "user"]);
assert.deepEqual([...codeFaults.get("KST_PARSE_ERROR")].sort(), ["user"]);
assert.deepEqual([...codeFaults.get("KST_REQUIRED_FIELD_MISSING")].sort(), ["system"]);

// (1) The object-literal shape: `code:` beside `fault:` in one literal.
const literalSite = scanFaultSites(
  `const d = { code: "KST_UNCAUGHT_REACTIVE_ERROR", fault: "user", params };`,
  "emitter.ts",
  new Map(),
);
assert.deepEqual(literalSite.pairs, [{ code: "KST_UNCAUGHT_REACTIVE_ERROR", fault: "user" }]);

// (2) The positional shape that motivated the row. The class is declared in one
// file with a labelled rest tuple; the emit site is in another and passes the
// code as an imported identifier, so a literal-only census sees nothing.
const laneClass = scanFaultEmitterClasses(
  `type LaneAttribution =
     | [fault: "system", params?: Record<string, string>, repairId?: string]
     | [fault: "user", params: Record<string, string>, repairId: string];
   export class ClientExecutionError extends Error {
     constructor(code: string, message: string, ...attribution: LaneAttribution) { super(code); }
   }`,
  "faults.ts",
);
assert.deepEqual(laneClass.get("ClientExecutionError"), { codeArg: 0, faultArg: 2 });

const positionalSite = scanFaultSites(
  `throw new ClientExecutionError(KST_UNCAUGHT_REACTIVE_ERROR, "unclaimed reactive error", "system", params);`,
  "unhandled-error.ts",
  laneClass,
);
assert.deepEqual(positionalSite.pairs, [{ code: "KST_UNCAUGHT_REACTIVE_ERROR", fault: "system" }]);

// (3) A second positional emitter puts `fault` at a different index. A hand
// roster would drift here; the position comes from the signature.
const writeSetClass = scanFaultEmitterClasses(
  "export class WriteSetRefusal extends Error {\n" +
    '  constructor(code: `KST_${string}`, fault: "user" | "system", message: string) { super(message); }\n' +
    "}",
  "write-set.ts",
);
assert.deepEqual(writeSetClass.get("WriteSetRefusal"), { codeArg: 0, faultArg: 1 });
assert.deepEqual(
  scanFaultSites(
    `throw new WriteSetRefusal("KST_REQUIRED_FIELD_MISSING", "system", "refused");`,
    "write-set.ts",
    writeSetClass,
  ).pairs,
  [{ code: "KST_REQUIRED_FIELD_MISSING", fault: "system" }],
);

// (4) Agreement passes on either admitted arm of a two-arm row.
assert.deepEqual(
  faultAxisFailures({
    pairs: [
      { code: "KST_UNCAUGHT_REACTIVE_ERROR", fault: "user", file: "unhandled-error.ts" },
      { code: "KST_UNCAUGHT_REACTIVE_ERROR", fault: "system", file: "unhandled-error.ts" },
    ],
    codeFaults,
  }),
  [],
);

// A single-arm row drifts in both directions, and the message names the code, the axis
// emitted, the axis registered, and the file.
const drifted = faultAxisFailures({
  pairs: [{ code: "KST_PARSE_ERROR", fault: "system", file: "parse.ts" }],
  codeFaults,
});
assert.equal(drifted.length, 1);
assert.match(drifted[0], /KST_PARSE_ERROR/);
assert.match(drifted[0], /"system"/);
assert.match(drifted[0], /"user"/);
assert.match(drifted[0], /parse\.ts/);

const systemRowDrift = faultAxisFailures({
  pairs: [{ code: "KST_REQUIRED_FIELD_MISSING", fault: "user", file: "write-set.ts" }],
  codeFaults,
});
assert.equal(systemRowDrift.length, 1);
assert.match(systemRowDrift[0], /KST_REQUIRED_FIELD_MISSING/);

// (5) An emitted code with no registry row is not this check's failure — (a)
// already owns unregistered emission, and two messages for one defect is noise.
assert.deepEqual(
  faultAxisFailures({
    pairs: [{ code: "KST_TEST_UNKNOWN", fault: "user", file: "x.ts" }],
    codeFaults,
  }),
  [],
);

// (6) Resolving an identifier argument by its name is only sound while the
// constant binds its own name. A constant that lies must fail the gate.
assert.deepEqual(
  codeConstantFailures(
    `export const KST_UNCAUGHT_REACTIVE_ERROR = "KST_UNCAUGHT_REACTIVE_ERROR";`,
    "patch-codes.ts",
  ),
  [],
);
const lyingConstant = codeConstantFailures(
  `export const KST_UNCAUGHT_REACTIVE_ERROR = "KST_SITE_IDENTITY_CORRESPONDENCE_INVALID";`,
  "patch-codes.ts",
);
assert.equal(lyingConstant.length, 1);
assert.match(lyingConstant[0], /KST_UNCAUGHT_REACTIVE_ERROR/);
assert.match(lyingConstant[0], /KST_SITE_IDENTITY_CORRESPONDENCE_INVALID/);

process.stdout.write(
  "lint-diagnostics.test: live registry, name form, value-position census, repair, emitter reachability, teaching disposition, and fault-axis agreement passed.\n",
);
