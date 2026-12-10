import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import { chmod, cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  SOLID_ECOSYSTEM as SOLID,
  RELEASE_PATCHES,
} from "../../packages/catalog/src/solid-ecosystem.gen.ts";
import { prepareSourceRuntime } from "../../packages/karst/scripts/prepare-source-runtime.mjs";

import {
  assertCleanReleaseOrigin,
  assertEcosystemPublicationBytes,
  assertExactNativeAuthority,
  assertFrozenReinstallIdentity,
  assertInstalledAgentAttachment,
  assertInstalledDatabaseJourney,
  assertInstalledNativeEditTransition,
  assertNoForbiddenProjectInputs,
  assertPublishedServerModule,
  assertLoopbackRegistry,
  assertInstalledProductLayout,
  assertNativeProjectBuild,
  assertInspectionShowsReceipt,
  assertServedProjectStatus,
  assertStylesheetPublicationBytes,
  assertReleaseDependencies,
  assertStagingInventory,
  assertSelectedToolchain,
  assertUnusedWatchmanGuard,
  bootstrapCommand,
  createUnavailableWatchmanGuard,
  expectedPnpmProjectPolicy,
  frozenInstallCommand,
  installedPackageNames,
  lifecyclePolicy,
  installedProjectProofFixture,
  installedProjectRefusalSince,
  nativeProjectSource,
  packStagingOnce,
  probeNativeArchive,
  publishExactArchive,
  readInstalledPublications,
  releaseCommit,
  releaseCutoffEnvironment,
  settleInstalledRevision,
  startInstalledProjectService,
  startLoopbackRegistry,
  stopInstalledProjectService,
  temporaryDistTag,
  karstAcquisitionSpecifier,
  verdaccioConfiguration,
  waitForInstalledProjectControl,
} from "./harness.mjs";

const REPOSITORY = join(import.meta.dirname, "../..");
const COMMIT = "0123456789abcdef0123456789abcdef01234567";
const VERSION = `0.0.0-dev.g${COMMIT}`;
const check = test;

function sha256(bytes) {
  return `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
}

function run(command, args, options = {}) {
  return new Promise((resolveRun, rejectRun) => {
    execFile(command, args, { encoding: "utf8", ...options }, (error, stdout, stderr) => {
      if (error !== null)
        rejectRun(new Error(`${command} failed: ${stderr || stdout || error.message}`));
      else resolveRun(stdout);
    });
  });
}

function metadata(commit = COMMIT, version = VERSION, dependencies = {}) {
  const dependencyRows = Object.entries(dependencies).map(([name, dependencyVersion]) => ({
    name,
    version: dependencyVersion,
    rule: "native-platform-execution",
  }));
  return {
    schema: "karst.standalone-release.v1",
    name: "karst",
    version,
    commit,
    resolutionCutoff: new Date().toISOString(),
    origins: [{ package: "@karst/cli", commit }],
    entries: [
      { id: "karst-bin", output: "dist/bin.js", disposition: "bundled" },
      { id: "worker", output: "dist/worker.js", disposition: "declared-worker" },
    ],
    projectExports: [
      {
        specifier: "karst/catalog",
        output: "dist/catalog/index.js",
        declarations: "dist/catalog/index.d.ts",
      },
    ],
    externals: { dependencies: dependencyRows, nativeInputs: dependencyRows },
    notices: { output: "THIRD_PARTY_NOTICES.md" },
    runtimeAssets: [{ path: "frozen/asset.js", digest: `sha256:${"0".repeat(64)}` }],
  };
}

async function stagingFixture(
  root,
  {
    commit = COMMIT,
    version = VERSION,
    extraFile = false,
    dependencies = {},
    optionalDependencies = {},
    directoryEntry = false,
  } = {},
) {
  const staging = join(root, "staging");
  await mkdir(join(staging, "dist/catalog"), { recursive: true });
  await mkdir(join(staging, "frozen"), { recursive: true });
  await writeFile(join(staging, "dist/bin.js"), "#!/usr/bin/env node\nexport {};\n", {
    mode: 0o755,
  });
  await writeFile(join(staging, "dist/worker.js"), "export {};\n");
  // Sorts before `dist/catalog/...` as a path and after the `catalog` directory as a name.
  await writeFile(join(staging, "dist/catalog-data.js"), "export {};\n");
  await writeFile(join(staging, "dist/catalog/index.js"), "export const catalog = {};\n");
  await writeFile(join(staging, "dist/catalog/index.d.ts"), "export declare const catalog: {};\n");
  await writeFile(join(staging, "frozen/asset.js"), "export {};\n");
  await writeFile(join(staging, "THIRD_PARTY_NOTICES.md"), "# Notices\n");
  const releaseMetadata = metadata(commit, version, { ...dependencies, ...optionalDependencies });
  const staged = [
    "THIRD_PARTY_NOTICES.md",
    "dist/bin.js",
    "dist/catalog-data.js",
    "dist/catalog/index.d.ts",
    "dist/catalog/index.js",
    "dist/worker.js",
    "frozen/asset.js",
    "package.json",
    "release-metadata.json",
  ];
  // npm also reads a directory entry; release metadata keeps the per-file roster.
  const files = directoryEntry
    ? [...staged.filter((path) => !path.startsWith("dist/catalog/")), "dist/catalog"].sort()
    : staged;
  const manifest = {
    name: "karst",
    version,
    private: false,
    type: "module",
    license: "AGPL-3.0-only",
    bin: { karst: "./dist/bin.js" },
    exports: {
      "./catalog": { types: "./dist/catalog/index.d.ts", import: "./dist/catalog/index.js" },
    },
    files,
    dependencies,
    ...(Object.keys(optionalDependencies).length === 0 ? {} : { optionalDependencies }),
    peerDependencies: {},
  };
  await writeFile(join(staging, "package.json"), `${JSON.stringify(manifest, null, 2)}\n`);
  releaseMetadata.files = await Promise.all(
    staged
      .filter((path) => path !== "release-metadata.json")
      .map(async (path) => ({ path, digest: sha256(await readFile(join(staging, path))) })),
  );
  await writeFile(
    join(staging, "release-metadata.json"),
    `${JSON.stringify(releaseMetadata, null, 2)}\n`,
  );
  if (extraFile) await writeFile(join(staging, "unadvertised.txt"), "not packed\n");
  return { staging, manifest, metadata: releaseMetadata };
}

async function repositoryFixture(root, commitMessage = "fixture") {
  const repositoryRoot = join(root, "repository");
  await mkdir(repositoryRoot);
  await run("git", ["init", "--quiet"], { cwd: repositoryRoot });
  await run("git", ["config", "user.email", "karst@example.invalid"], { cwd: repositoryRoot });
  await run("git", ["config", "user.name", "Karst fixture"], { cwd: repositoryRoot });
  await writeFile(join(repositoryRoot, "tracked.txt"), `${commitMessage}\n`);
  await run("git", ["add", "tracked.txt"], { cwd: repositoryRoot });
  await run("git", ["commit", "--quiet", "-m", commitMessage], { cwd: repositoryRoot });
  const commit = (await run("git", ["rev-parse", "HEAD"], { cwd: repositoryRoot })).trim();
  return { repositoryRoot, commit, version: `0.0.0-dev.g${commit}` };
}

check("derives the release commit and only the computed temporary tag", () => {
  assert.equal(releaseCommit(VERSION), COMMIT);
  assert.equal(temporaryDistTag(COMMIT), `karst-dev-g${COMMIT}`);
  assert.equal(karstAcquisitionSpecifier(VERSION), `karst@${VERSION}`);
  assert.throws(() => releaseCommit("0.0.0-dev.g0123456"), /full immutable git commit/u);
  assert.throws(() => temporaryDistTag("latest"), /full lowercase git commit/u);
  for (const selection of ["latest", "next", "*", "^0.0.0", "0.0.0-dev.g0123456"]) {
    assert.throws(() => karstAcquisitionSpecifier(selection), /full immutable git commit/u);
  }
});

check("defaults the installed product proof to server functions without a database", () => {
  const temporary = installedProjectProofFixture();
  assert.equal(temporary.kind, "no-database-server");
  assert.equal(temporary.database, "absent");
  assert.deepEqual(
    temporary.sources.map((file) => file.path),
    ["src/standalone-helper.ts", "src/ops.server.ts"],
  );
  assert.match(temporary.sources.at(-1).source, /export function greeting/u);

  const database = installedProjectProofFixture("database");
  assert.equal(database.database, "pglite");
  assert.deepEqual(
    database.sources.map((file) => file.path),
    ["src/standalone-helper.ts", "src/schema.ts", "src/ops.server.ts"],
  );
  assert.throws(() => installedProjectProofFixture("unknown"), /no-database-server or database/u);
});

check("binds one installed database journey to one worker and one human-confirmed cleanup", () => {
  const worker = {
    processId: 4100,
    incarnation: 1,
    dataDirectoryIdentity: { dev: 7, ino: 11, mode: 16_384 },
  };
  const restartedWorker = {
    processId: 4200,
    incarnation: 2,
    dataDirectoryIdentity: worker.dataDirectoryIdentity,
  };
  const rows = [
    { id: "00000000-0000-8000-8000-0000000000a1", title: "updated while removed" },
    { id: "00000000-0000-8000-8000-0000000000a2", title: "updated after cleanup" },
  ];
  const input = {
    steps: [
      "opening",
      "server",
      "style",
      "additive",
      "removal",
      "revert",
      "fresh-removal",
      "cleanup",
      "post-cleanup-redeclare",
      "restart",
    ].map((name, index, steps) => ({
      name,
      durationMs: index + 1,
      accepted: { head: { sessionId: "s", walEpoch: "e", seq: index, projectId: `p${index}` } },
      worker: index === steps.length - 1 ? restartedWorker : worker,
    })),
    beforeCleanupRows: [
      { ...rows[0], note: "preserved" },
      { ...rows[1], title: "written by removal revision", note: "written after revert" },
    ],
    afterCleanupRows: rows,
    afterRestartRows: rows,
    cleanup: {
      planId: "plan-note",
      operationId: `dbc1_b3:${"a".repeat(32)}`,
      requestedBy: "mcp",
      confirmedBy: "installed-cli",
      blockingRevisions: [],
      outcome: "completed",
      deletedField: "note",
    },
    postCleanupRedeclareRows: rows.map((row) => ({ ...row, note: null })),
  };
  const receipt = assertInstalledDatabaseJourney(input);
  assert.equal(receipt.engineOpenCount, 2);
  assert.equal(receipt.worker.processId, worker.processId);
  assert.deepEqual(receipt.afterRestartRows, rows);
  const accepted = input.steps[0].accepted;
  const secret = "live-attachment-credential-must-not-appear";
  assert.equal(
    assertInstalledAgentAttachment(
      {
        ok: true,
        result: {
          kind: "attachment",
          attachment: {
            credential: secret,
            acceptedHead: {
              projectId: accepted.head.projectId,
              seq: accepted.head.seq,
              walEpoch: accepted.head.walEpoch,
              sessionId: accepted.head.sessionId,
            },
          },
        },
      },
      accepted,
    ),
    secret,
  );
  assert.throws(
    () =>
      assertInstalledAgentAttachment(
        {
          ok: true,
          result: {
            kind: "attachment",
            attachment: { credential: secret, acceptedHead: { ...accepted.head, seq: 999 } },
          },
        },
        accepted,
      ),
    (error) => {
      assert.doesNotMatch(error.message, new RegExp(secret, "u"));
      return /attachment-head-mismatch/u.test(error.message);
    },
  );
  assert.throws(
    () =>
      assertInstalledDatabaseJourney({
        ...input,
        steps: input.steps.map((step, index) =>
          index === 4 ? { ...step, worker: { ...worker, processId: 4200, incarnation: 2 } } : step,
        ),
      }),
    /one PGlite worker/u,
  );
  assert.throws(
    () =>
      assertInstalledDatabaseJourney({
        ...input,
        cleanup: { ...input.cleanup, confirmedBy: "mcp" },
      }),
    /installed human CLI/u,
  );
  assert.throws(
    () =>
      assertInstalledDatabaseJourney({
        ...input,
        afterCleanupRows: [rows[0], { ...rows[1], title: "written by removal revision" }],
      }),
    /preserve rows/u,
  );
  assert.throws(
    () =>
      assertInstalledDatabaseJourney({
        ...input,
        afterRestartRows: [{ ...rows[0], title: "lost" }, rows[1]],
      }),
    /restart changed remaining database rows/u,
  );
});

check("accepts only canonical numeric IPv4 loopback registries", () => {
  assert.equal(assertLoopbackRegistry("http://127.0.0.1:4873"), "http://127.0.0.1:4873/");
  for (const url of [
    "https://127.0.0.1:4873/",
    "http://localhost:4873/",
    "http://registry.npmjs.org/",
    "http://10.0.0.2:4873/",
    "http://user:secret@127.0.0.1:4873/",
  ])
    assert.throws(() => assertLoopbackRegistry(url), /registry/u);
});

check("configures karst and the script fixture as local-only while proxying other packages", () => {
  const config = verdaccioConfiguration({ storage: "/tmp/karst-storage", port: 4873 });
  assert.match(config, /^max_body_size: 64mb$/mu);
  const karst = config.slice(config.indexOf("  karst:"), config.indexOf("  '@*/*':"));
  assert.doesNotMatch(karst, /proxy:/u);
  const fixture = config.slice(
    config.indexOf("  karst-script-policy-fixture:"),
    config.indexOf("  '@*/*':"),
  );
  assert.match(fixture, /publish: \$all/u);
  assert.doesNotMatch(fixture, /proxy:/u);
  assert.match(config, /'@\*\/\*':[\s\S]*proxy: npmjs/u);
  assert.match(config, /'\*\*':[\s\S]*publish: \$authenticated[\s\S]*proxy: npmjs/u);
  assert.match(config, /url: https:\/\/registry\.npmjs\.org\//u);
});

check("rejects non-loopback Verdaccio configuration", () => {
  assert.throws(() => verdaccioConfiguration({ storage: "relative", port: 4873 }), /absolute/u);
  assert.throws(
    () => verdaccioConfiguration({ storage: "/tmp/storage", host: "0.0.0.0", port: 4873 }),
    /loopback/u,
  );
  assert.throws(() => verdaccioConfiguration({ storage: "/tmp/storage", port: 0 }), /loopback/u);
});

check("accepts only the exact release dependency and native probe roster", () => {
  // Binding packages arrive through their wrappers' optional dependencies, not the release's.
  const required = { esbuild: "0.28.1", "@tailwindcss/oxide": "4.3.2", lightningcss: "1.32.0" };
  const optional = { bufferutil: "4.1.0", "utf-8-validate": "6.0.6" };
  const manifest = { dependencies: required, optionalDependencies: optional, peerDependencies: {} };
  const dependencies = Object.entries({ ...required, ...optional }).map(([name, version]) => ({
    name,
    version,
    rule: "native-platform-execution",
  }));
  assert.doesNotThrow(() =>
    assertReleaseDependencies({
      manifest,
      metadata: { externals: { dependencies, nativeInputs: dependencies } },
    }),
  );
});

check("rejects dependency ranges, drift and missing native identities", () => {
  assert.throws(
    () =>
      assertReleaseDependencies({
        manifest: { dependencies: { esbuild: "^0.28.1" } },
        metadata: {
          externals: { dependencies: [{ name: "esbuild", version: "0.28.1" }], nativeInputs: [] },
        },
      }),
    /not exact/u,
  );
  assert.throws(
    () =>
      assertReleaseDependencies({
        manifest: { dependencies: { esbuild: "0.28.1" } },
        metadata: {
          externals: { dependencies: [{ name: "esbuild", version: "0.28.0" }], nativeInputs: [] },
        },
      }),
    /differs/u,
  );
});

check("derives package-name bootstrap policies independently of installed versions", () => {
  const releaseMetadata = {
    externals: {
      dependencies: [
        { name: "esbuild", version: "0.28.1" },
        { name: "esbuild", version: "0.27.0" },
      ],
    },
    lifecycleScripts: {
      bootstrap: ["esbuild"],
      generatedProject: ["esbuild"],
    },
  };
  const policy = lifecyclePolicy(releaseMetadata, "bootstrap");
  assert.deepEqual(policy.packages, ["esbuild"]);
  assert.equal(policy.npm, "--allow-scripts=esbuild");
  assert.deepEqual(policy.pnpm, ["--allow-build=esbuild"]);
  assert.deepEqual(
    bootstrapCommand({
      manager: "npm",
      version: VERSION,
      projectDirectory: "npm-app",
      policy,
    }),
    {
      manager: "npm",
      command: "npx",
      args: ["--allow-scripts=esbuild", `karst@${VERSION}`, "create", "npm-app", "--use-npm"],
      // Neither one-off command can deny an install script, so both skip unapproved ones.
      environment: { npm_config_strict_allow_scripts: "false" },
      acquisition: `karst@${VERSION}`,
    },
  );
  const pnpmBootstrap = bootstrapCommand({
    manager: "pnpm",
    version: VERSION,
    projectDirectory: "pnpm-app",
    policy,
  });
  assert.deepEqual(pnpmBootstrap.args, [
    "--allow-build=esbuild",
    "dlx",
    `karst@${VERSION}`,
    "create",
    "pnpm-app",
    "--use-pnpm",
  ]);
  assert.deepEqual(pnpmBootstrap.environment, { pnpm_config_strict_dep_builds: "false" });
});

check(
  "bounds a proof's npm installs by the staged release's cutoff, and none of pnpm's",
  async () => {
    const cut = metadata();
    assert.deepEqual(await releaseCutoffEnvironment({ manager: "npm", metadata: cut }), {
      npm_config_before: cut.resolutionCutoff,
    });
    const exempt = [{ name: "karst", version: VERSION }];
    assert.deepEqual(
      await releaseCutoffEnvironment({ manager: "pnpm", metadata: cut, exempt }),
      {},
    );
    const { resolutionCutoff: _absent, ...uncut } = metadata();
    await assert.rejects(
      async () => releaseCutoffEnvironment({ manager: "npm", metadata: uncut }),
      /no valid resolution cutoff/u,
    );
  },
);

check(
  "requires frozen reinstall to preserve registry, lock, and installed authority identity",
  () => {
    const before = {
      lockDigest: "sha256:lock",
      installedAuthorityIdentity: "sha256:authority",
    };
    const after = { ...before };
    assert.deepEqual(
      assertFrozenReinstallIdentity({
        before,
        after,
        registryStorageBefore: "sha256:registry",
        registryStorageAfter: "sha256:registry",
      }),
      {
        lockDigest: before.lockDigest,
        installedAuthorityIdentity: before.installedAuthorityIdentity,
        registryStorageIdentity: "sha256:registry",
      },
    );
    assert.throws(
      () =>
        assertFrozenReinstallIdentity({
          before,
          after: { ...after, lockDigest: "sha256:changed" },
          registryStorageBefore: "sha256:registry",
          registryStorageAfter: "sha256:registry",
        }),
      /lock digest changed/u,
    );
    assert.throws(
      () =>
        assertFrozenReinstallIdentity({
          before,
          after: { ...after, installedAuthorityIdentity: "sha256:changed" },
          registryStorageBefore: "sha256:registry",
          registryStorageAfter: "sha256:registry",
        }),
      /installed authority identity changed/u,
    );
    assert.throws(
      () =>
        assertFrozenReinstallIdentity({
          before,
          after,
          registryStorageBefore: "sha256:registry",
          registryStorageAfter: "sha256:changed",
        }),
      /registry storage identity changed/u,
    );
  },
);

check("binds the native build to Solid and the selected Karst project interfaces", () => {
  const source = nativeProjectSource();
  for (const specifier of ["solid-js", "karst/auth", "karst/catalog", "karst/db", "karst/storage"])
    assert.match(source, new RegExp(JSON.stringify(specifier), "u"));
  assert.deepEqual(
    assertNativeProjectBuild({
      source,
      typesCode: 0,
      buildCode: 0,
      outputs: ["client/assets/index.css", "client/assets/index.js", "client/index.html"],
    }),
    {
      specifiers: ["solid-js", "karst/auth", "karst/catalog", "karst/db", "karst/storage"],
      outputs: ["client/assets/index.css", "client/assets/index.js", "client/index.html"],
    },
  );
  assert.throws(
    () =>
      assertNativeProjectBuild({
        source: source.replace('import { Button } from "karst/catalog";\n', ""),
        typesCode: 0,
        buildCode: 0,
        outputs: ["assets/index.css", "assets/index.js", "index.html"],
      }),
    /missing selected project interface/u,
  );
  assert.throws(
    () =>
      assertNativeProjectBuild({
        source,
        typesCode: 0,
        buildCode: 1,
        outputs: [],
      }),
    /native build failed/u,
  );
  assert.throws(
    () =>
      assertNativeProjectBuild({
        source,
        typesCode: 1,
        buildCode: 0,
        outputs: ["assets/index.css", "assets/index.js", "index.html"],
      }),
    /native project types generation failed/u,
  );
});

/** A control `inspect` status serving `head` from the filesystem writer. */
function servedStatus(head, served = { publicationRef: "pub", versionId: "version" }) {
  return {
    session: { kind: "accepted", head },
    saved: {
      kind: "captured",
      revision: {
        attachmentId: "project-source",
        bindingIncarnation: 1,
        generation: 7,
        contentId: "content",
      },
    },
    acknowledgement: { kind: "present", acknowledgement: { generation: 11, sourceCount: 2 } },
    sourceSynchronization: {
      kind: "synchronized",
      acceptedHead: head,
      generation: 11,
      contentId: "content",
      sourceCount: 2,
    },
    correspondence: "synchronized",
    bindingPhase: "synced",
    bindingMode: "filesystem-writer",
    confirmation: { kind: "none" },
    delivery: { kind: "served", acceptedHead: head },
    application: { kind: "active", acceptedHead: head, ...served },
    promotion: { kind: "served", availability: "active", acceptedHead: head, ...served },
    agent: { kind: "none" },
  };
}

const SERVED_HEAD = { sessionId: "s", walEpoch: "e", seq: 4, projectId: "p" };

check("requires one saved and served accepted head in project inspection", () => {
  const status = servedStatus(SERVED_HEAD);
  const receipt = {
    head: SERVED_HEAD,
    generation: 7,
    contentId: "content",
    publicationRef: "pub",
    versionId: "version",
  };
  assert.deepEqual(assertServedProjectStatus(status), receipt);
  assert.throws(
    () =>
      assertServedProjectStatus({
        ...status,
        promotion: { ...status.promotion, availability: "durable-prior" },
      }),
    /not active and served/u,
  );
  assert.throws(
    () =>
      assertServedProjectStatus({
        ...status,
        sourceSynchronization: { ...status.sourceSynchronization, generation: 12 },
      }),
    /saved and synchronized source identities differ/u,
  );
  assert.throws(
    () =>
      assertServedProjectStatus({
        ...status,
        sourceSynchronization: { ...status.sourceSynchronization, contentId: "other" },
      }),
    /saved and synchronized source identities differ/u,
  );
  assert.throws(
    () =>
      assertServedProjectStatus({
        ...status,
        delivery: { kind: "served", acceptedHead: { ...SERVED_HEAD, seq: 3 } },
      }),
    /delivery head differs/u,
  );

  const head = "sessionId=s epoch=e seq=4 projectId=p";
  const text = [
    "service: running",
    `session: accepted ${head}`,
    `application: active accepted={${head}} publication=pub version=version generation=3 manifest=m endpoint=http://127.0.0.1:1`,
    "",
  ].join("\n");
  assertInspectionShowsReceipt(text, receipt);
  assert.throws(
    () => assertInspectionShowsReceipt(text.replace("version=version", "version=other"), receipt),
    /does not show the served revision seq 4/u,
  );
  assert.throws(
    () =>
      assertInspectionShowsReceipt(text.replace("service: running", "service: stopped"), receipt),
    /does not show the served revision/u,
  );
});

check("surfaces only diagnostics emitted by the requested installed revision", () => {
  const prior = "diagnostic: KST_PARSE_ERROR: prior refusal\nservice: running\n";
  const current = `${prior}diagnostic: KST_INLINE_HANDLER_ID_MISMATCH: stale callable occurrence\n`;
  assert.equal(
    installedProjectRefusalSince(current, prior),
    "diagnostic: KST_INLINE_HANDLER_ID_MISMATCH: stale callable occurrence",
  );
  assert.equal(installedProjectRefusalSince(prior, prior), null);
  assert.throws(() => installedProjectRefusalSince(current, -1), /input is invalid/u);
});

const PRIOR_HEAD = { sessionId: "session", walEpoch: "epoch", seq: 1, projectId: "prior-project" };
const PRIOR = { head: PRIOR_HEAD };
const SUCCESSOR_STATUS = servedStatus(
  { ...PRIOR_HEAD, seq: 2, projectId: "next-project" },
  { publicationRef: "next-publication", versionId: "next-version" },
);
const SAVED_REVISION = {
  attachmentId: "project-source",
  bindingIncarnation: 1,
  generation: 7,
  contentId: "b3:workspace",
};

/** The filesystem writer holding `patchId`'s candidate while the prior head still serves. */
function heldStatus(patchId, overrides = {}) {
  const prior = servedStatus(PRIOR_HEAD, {
    publicationRef: "prior-publication",
    versionId: "prior-version",
  });
  return {
    ...prior,
    saved: { kind: "captured", revision: SAVED_REVISION },
    sourceSynchronization: { kind: "held", acceptedHead: PRIOR_HEAD },
    correspondence: "held",
    bindingPhase: "awaiting-confirmation",
    confirmation: {
      kind: "required",
      patchId,
      candidateKey: {
        workspace: SAVED_REVISION,
        head: PRIOR_HEAD,
        derivationFingerprint: "dc1_b3:derivation",
      },
    },
    ...overrides,
  };
}

function confirmationReply(kind) {
  return { ok: true, result: { kind: "confirmation", outcome: { kind } } };
}

function installedRevisionSettlementInput(statuses, overrides = {}) {
  const transitions = Array.isArray(statuses) ? [...statuses] : [statuses];
  return {
    prior: PRIOR,
    waitForTransition: async (predicate) => {
      while (transitions.length > 0) {
        const next = transitions.shift();
        if (predicate(next)) return next;
      }
      assert.fail("revision settlement exhausted its inspection transitions");
    },
    confirm: async () => assert.fail("ordinary revision unexpectedly requested confirmation"),
    ...overrides,
  };
}

check("settles ordinary installed revisions without confirmation", async () => {
  const settled = await settleInstalledRevision(installedRevisionSettlementInput(SUCCESSOR_STATUS));
  assert.equal(settled.head.seq, 2);
  assert.equal(settled.versionId, "next-version");
});

check("confirms each exact held workspace revision until the successor serves", async () => {
  const workspaceId = `aa1_b3:${"a".repeat(32)}`;
  const held = heldStatus(workspaceId);
  const confirmations = [];
  const settled = await settleInstalledRevision(
    installedRevisionSettlementInput([held, held, SUCCESSOR_STATUS], {
      confirm: async (transition) => {
        confirmations.push(transition);
        return confirmationReply("reconciling");
      },
    }),
  );
  assert.deepEqual(confirmations, [
    { kind: "confirmation", patchId: workspaceId, candidateKey: held.confirmation.candidateKey },
  ]);
  assert.equal(settled.head.seq, 2);
});

check("waits past a superseded workspace confirmation until one exact held candidate", async () => {
  const staleId = `aa1_b3:${"a".repeat(32)}`;
  const heldId = `aa1_b3:${"b".repeat(32)}`;
  const deriving = { bindingPhase: "deriving", correspondence: "synchronized" };
  const currentCandidate = heldStatus(staleId, deriving);
  const staleCandidates = [
    { attachmentId: "superseding-source" },
    { bindingIncarnation: 2 },
    { generation: 8 },
    { contentId: "b3:superseding" },
  ].map((change) =>
    heldStatus(staleId, {
      ...deriving,
      saved: { kind: "captured", revision: { ...SAVED_REVISION, ...change } },
    }),
  );
  const confirmations = [];
  const settled = await settleInstalledRevision(
    installedRevisionSettlementInput(
      [
        ...staleCandidates,
        currentCandidate,
        heldStatus(staleId, { bindingPhase: "deriving" }),
        heldStatus(heldId),
        SUCCESSOR_STATUS,
      ],
      {
        confirm: async ({ patchId }) => {
          confirmations.push(patchId);
          return confirmationReply("reconciling");
        },
      },
    ),
  );
  assert.deepEqual(confirmations, [heldId]);
  assert.equal(settled.head.seq, 2);
});

check(
  "fails closed on mismatched held bases and refused or malformed confirmation outcomes",
  async () => {
    const id = `aa1_b3:${"c".repeat(32)}`;
    const matching = heldStatus(id);
    const other = { ...PRIOR_HEAD, seq: 9, projectId: "other-project" };
    await assert.rejects(
      settleInstalledRevision(
        installedRevisionSettlementInput(
          heldStatus(id, {
            confirmation: {
              ...matching.confirmation,
              candidateKey: { ...matching.confirmation.candidateKey, head: other },
            },
          }),
        ),
      ),
      /confirmation basis differs from the accepted head/u,
    );
    await assert.rejects(
      settleInstalledRevision(
        installedRevisionSettlementInput(
          heldStatus(id, {
            session: { kind: "accepted", head: { ...PRIOR_HEAD, seq: 2, projectId: "other" } },
          }),
        ),
      ),
      /confirmation session differs from the accepted head/u,
    );
    for (const state of [
      { bindingPhase: "invalid", correspondence: "held" },
      { bindingPhase: "awaiting-confirmation", correspondence: "mismatch" },
      { bindingPhase: "deriving", correspondence: "mismatch" },
      { bindingPhase: "detached", correspondence: "held" },
      { bindingPhase: "held", correspondence: "held" },
    ]) {
      await assert.rejects(
        settleInstalledRevision(
          installedRevisionSettlementInput([heldStatus(id, state), SUCCESSOR_STATUS]),
        ),
        /workspace confirmation is not in the exact held phase/u,
      );
    }
    await assert.rejects(
      settleInstalledRevision(
        installedRevisionSettlementInput(
          heldStatus(id, { delivery: { kind: "served", acceptedHead: other } }),
        ),
      ),
      /retained served head differs from the accepted head/u,
    );
    await assert.rejects(
      settleInstalledRevision(
        installedRevisionSettlementInput(
          heldStatus(id, {
            confirmation: { kind: "agent-working-draft", operations: [] },
          }),
        ),
      ),
      /unsupported confirmation state/u,
    );
    for (const reply of [
      { ok: false, error: { code: "KST_CONTROL_PROTOCOL_INVALID" } },
      confirmationReply("stale"),
      { ok: true, result: { kind: "inspect" } },
    ]) {
      await assert.rejects(
        settleInstalledRevision(
          installedRevisionSettlementInput(matching, { confirm: async () => reply }),
        ),
        /confirmation did not accept the held revision/u,
      );
    }
  },
);

check(
  "joins an installed native edit to the exact release composition without external Watchman",
  () => {
    const opening = {
      head: { sessionId: "session", walEpoch: "epoch", seq: 3, projectId: "npr2_b3:opening" },
      generation: 7,
      contentId: "content-opening",
      publicationRef: "publication-opening",
      versionId: "version-opening",
    };
    const successor = {
      head: { ...opening.head, seq: 4, projectId: "npr2_b3:successor" },
      generation: 9,
      contentId: "content-successor",
      publicationRef: "publication-successor",
      versionId: "version-successor",
    };
    const composition = {
      karstVersion: VERSION,
      commit: COMMIT,
      archiveIntegrity: `sha512-${Buffer.alloc(64).toString("base64")}`,
      installedAuthorityIdentity: "sha256:installed-authority",
    };
    const watchmanGuard = { executable: "watchman", attempted: false };
    const receipt = assertInstalledNativeEditTransition({
      opening,
      successor,
      composition,
      watchmanGuard,
    });
    assert.equal(receipt.observer, "chokidar@5.0.0-fixed-production-composition");
    assert.deepEqual(receipt.from, {
      head: opening.head,
      generation: 7,
      contentId: "content-opening",
    });
    assert.deepEqual(receipt.to, {
      head: successor.head,
      generation: 9,
      contentId: "content-successor",
    });
    assert.deepEqual(receipt.externalWatchman, watchmanGuard);

    assert.throws(
      () =>
        assertInstalledNativeEditTransition({
          opening,
          successor: { ...successor, head: { ...successor.head, walEpoch: "other" } },
          composition,
          watchmanGuard,
        }),
      /changed session or WAL epoch/u,
    );
    assert.throws(
      () =>
        assertInstalledNativeEditTransition({
          opening,
          successor: { ...successor, generation: opening.generation },
          composition,
          watchmanGuard,
        }),
      /did not advance the saved workspace generation/u,
    );
    assert.throws(
      () =>
        assertInstalledNativeEditTransition({
          opening,
          successor,
          composition,
          watchmanGuard: { executable: "watchman", attempted: true },
        }),
      /attempted an external Watchman executable/u,
    );
  },
);

check("makes an external Watchman executable unavailable and records every attempt", async () => {
  const root = await mkdtemp(join(tmpdir(), "karst-watchman-unavailable-"));
  try {
    const guard = await createUnavailableWatchmanGuard(root);
    assert.deepEqual(await assertUnusedWatchmanGuard(guard), {
      executable: "watchman",
      attempted: false,
    });
    const result = await new Promise((resolveResult) => {
      execFile(
        guard.executablePath,
        ["watch-project", root],
        {
          encoding: "utf8",
          env: { ...process.env, KARST_T9D_WATCHMAN_GUARD_MARKER: guard.markerPath },
        },
        (error, stdout, stderr) => resolveResult({ error, stdout, stderr }),
      );
    });
    assert.equal(result.error?.code, 127);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "");
    assert.equal(await readFile(guard.markerPath, "utf8"), `watch-project ${root}\n`);
    await assert.rejects(
      assertUnusedWatchmanGuard(guard),
      /external Watchman executable was attempted/u,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

check("requires acquired, published, and served ecosystem bytes to be identical", () => {
  const bytes = Buffer.from("export const router = true;\n");
  const receipt = {
    compilerInputs: {
      sortedRequestedSpecifiers: ["@solidjs/router", "karst/helm"],
      ecosystemCandidateDigest: "b3:candidate",
      ecosystemModuleHash: "b3:module",
      ecosystemModuleUrl: "/m/b3-module.js",
    },
  };
  const candidate = {
    ecosystemCandidateDigest: "b3:candidate",
    ecosystemModuleHash: "b3:module",
    ecosystemModuleUrl: "/m/b3-module.js",
    sortedRequestedSpecifiers: ["@solidjs/router", "karst/helm"],
    bytesBase64: bytes.toString("base64"),
  };
  const files = [
    {
      digest: "b3:module",
      servedPath: "/m/b3-module.js",
      encoding: "base64",
      content: bytes.toString("base64"),
    },
  ];
  assert.deepEqual(
    assertEcosystemPublicationBytes({ receipt, candidate, files, servedBytes: bytes }),
    {
      candidateDigest: "b3:candidate",
      moduleHash: "b3:module",
      moduleUrl: "/m/b3-module.js",
      specifiers: ["@solidjs/router", "karst/helm"],
      byteDigest: sha256(bytes),
    },
  );
  assert.throws(
    () =>
      assertEcosystemPublicationBytes({
        receipt,
        candidate,
        files,
        servedBytes: Buffer.from("drift"),
      }),
    /ecosystem bytes differ/u,
  );
});

check("binds native compiler identities to the exact project lock and install", () => {
  const expected = [
    { name: "@tailwindcss/oxide", version: "4.3.2" },
    { name: "esbuild", version: "0.28.1" },
    { name: "lightningcss", version: "1.32.0" },
  ];
  assert.deepEqual(
    assertExactNativeAuthority({ expected, installed: expected, locked: expected }),
    expected,
  );
  assert.throws(
    () =>
      assertExactNativeAuthority({
        expected,
        installed: expected.map((row) =>
          row.name === "esbuild" ? { ...row, version: "0.28.0" } : row,
        ),
        locked: expected,
      }),
    /installed native identity differs/u,
  );
  assert.throws(
    () =>
      assertExactNativeAuthority({
        expected,
        installed: expected,
        locked: expected.filter((row) => row.name !== "lightningcss"),
      }),
    /lock has no exact native identity/u,
  );
});

check("requires published and served stylesheet bytes to be identical", () => {
  const bytes = Buffer.from("main{color:red}\n");
  const receipt = {
    stylesheetGraph: {
      compileInputId: "b3:input",
      artifactId: "b3:artifact",
      cssDigest: "b3:css",
    },
  };
  const files = [{ digest: "b3:css", encoding: "utf8", content: bytes.toString("utf8") }];
  assert.deepEqual(assertStylesheetPublicationBytes({ receipt, files, servedBytes: bytes }), {
    compileInputId: "b3:input",
    artifactId: "b3:artifact",
    cssDigest: "b3:css",
    byteDigest: sha256(bytes),
  });
  assert.throws(
    () => assertStylesheetPublicationBytes({ receipt, files, servedBytes: Buffer.from("drift") }),
    /stylesheet bytes differ/u,
  );
});

check(
  "reads a served project's publication from its accepted history once the service stops",
  { timeout: 300_000 },
  async () => {
    await prepareSourceRuntime();
    const projectPath = await mkdtemp(join(tmpdir(), "karst-history-"));
    let running;
    try {
      const fixture = installedProjectProofFixture();
      await mkdir(join(projectPath, "src"));
      await writeFile(
        join(projectPath, "karst.config.json"),
        JSON.stringify({
          data: { database: { kind: "sqlite" } },
          agent: { protocols: ["patch"] },
          authoring: { nativeFilesystem: true },
        }),
      );
      await writeFile(
        join(projectPath, "src/app.tsx"),
        "export default function App() { return <main>history</main>; }\n",
      );
      for (const file of fixture.sources) {
        await writeFile(join(projectPath, file.path), file.source);
      }
      // The checkout's source CLI serves the project as the installed bin would.
      const localBin = join(projectPath, "karst");
      await writeFile(
        localBin,
        `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(join(REPOSITORY, "tools/karst-source.mjs"))} "$@"\n`,
        { mode: 0o755 },
      );
      running = await startInstalledProjectService({
        project: { projectPath, localBin },
        repositoryRoot: REPOSITORY,
      });
      const opening = running.opening.receipt;
      await assert.rejects(
        readInstalledPublications(projectPath, [opening]),
        /mutation lease refused \(held\)/u,
      );
      await stopInstalledProjectService(running);
      running = undefined;

      const [publication] = await readInstalledPublications(projectPath, [opening]);
      assert.equal(publication.receipt.publicationRef, opening.publicationRef);
      assert.equal(assertPublishedServerModule(publication, "absent").callable, "greeting");
      assert.throws(
        () => assertPublishedServerModule(publication, "pglite"),
        /published the wrong \.ts schema/u,
      );
      await assert.rejects(
        readInstalledPublications(projectPath, [{ ...opening, publicationRef: "pp1_b3:other" }]),
        /publication differs at seq 0/u,
      );
      await assert.rejects(
        readInstalledPublications(projectPath, [{ ...opening, head: { ...opening.head, seq: 9 } }]),
        /has no revision at seq 9/u,
      );
    } finally {
      if (running !== undefined) await stopInstalledProjectService(running);
      await rm(projectPath, { recursive: true, force: true });
    }
  },
);

check("admits a lifecycle name from the release's installed closure", async () => {
  const metadata = {
    externals: {
      dependencies: [{ name: "published", version: "1.0.0" }],
      installedPackages: ["@scope/inner", "published", "transitive-native"],
    },
    lifecycleScripts: { bootstrap: ["@scope/inner", "transitive-native"] },
  };
  const names = await installedPackageNames({ metadata });
  assert.deepEqual(names, ["@scope/inner", "published", "transitive-native"]);
  assert.throws(() => lifecyclePolicy(metadata, "bootstrap"), /unselected package @scope\/inner/u);
  assert.equal(
    lifecyclePolicy(metadata, "bootstrap", names).npm,
    "--allow-scripts=@scope/inner,transitive-native",
  );
  assert.throws(
    () =>
      lifecyclePolicy(
        { ...metadata, lifecycleScripts: { bootstrap: ["unreviewed-native"] } },
        "bootstrap",
        names,
      ),
    /unselected package unreviewed-native/u,
  );
  assert.deepEqual(
    await installedPackageNames({ metadata: { externals: { dependencies: [] } } }),
    [],
  );
});

check("rejects lifecycle policy drift and non-immutable bootstrap inputs", () => {
  const metadata = {
    externals: { dependencies: [{ name: "esbuild", version: "0.28.1" }] },
    lifecycleScripts: { bootstrap: ["unreviewed-native"] },
  };
  assert.throws(() => lifecyclePolicy(metadata, "bootstrap"), /unselected package/u);
  assert.throws(
    () =>
      lifecyclePolicy(
        {
          ...metadata,
          lifecycleScripts: { bootstrap: ["esbuild@0.28.1"] },
        },
        "bootstrap",
      ),
    /not a package name/u,
  );
  assert.throws(
    () =>
      lifecyclePolicy(
        {
          ...metadata,
          lifecycleScripts: { bootstrap: ["esbuild", "esbuild"] },
        },
        "bootstrap",
      ),
    /not sorted and unique/u,
  );
  assert.throws(
    () =>
      bootstrapCommand({
        manager: "npm",
        version: "latest",
        projectDirectory: "app",
        policy: { npm: "--allow-scripts=esbuild", pnpm: ["--allow-build=esbuild"] },
      }),
    /full immutable/u,
  );
  assert.throws(
    () =>
      bootstrapCommand({
        manager: "npm",
        version: VERSION,
        projectDirectory: "/tmp/app",
        policy: { npm: "--allow-scripts=esbuild", pnpm: ["--allow-build=esbuild"] },
      }),
    /relative/u,
  );
});

check("keeps frozen reinstall commands native to each manager", () => {
  assert.deepEqual(frozenInstallCommand("npm"), { command: "npm", args: ["ci"] });
  assert.deepEqual(frozenInstallCommand("pnpm"), {
    command: "pnpm",
    args: ["install", "--frozen-lockfile"],
  });
});

check("distinguishes pnpm lock settings from local dependency inputs", () => {
  const inputs = {
    manager: "pnpm",
    manifestText: JSON.stringify({ dependencies: { karst: VERSION } }),
    npmrcText: "registry=http://127.0.0.1:4873/\n",
    policyText: "packages:\n  - .\n",
    lockText: [
      "lockfileVersion: '9.0'",
      "settings:",
      "  excludeLinksFromLockfile: false",
      "importers:",
      "  .:",
      "    dependencies:",
      "      karst:",
      `        specifier: ${VERSION}`,
      `        version: ${VERSION}`,
      "",
    ].join("\n"),
  };
  assert.doesNotThrow(() => assertNoForbiddenProjectInputs(inputs));
  for (const protocol of ["file", "link", "workspace"]) {
    assert.throws(
      () =>
        assertNoForbiddenProjectInputs({
          ...inputs,
          lockText: `${inputs.lockText}      checkout:\n        specifier: ${protocol}:../karst\n`,
        }),
      new RegExp(`forbidden ${protocol}:`, "u"),
    );
  }
  assert.throws(
    () =>
      assertNoForbiddenProjectInputs({
        ...inputs,
        lockText: `${inputs.lockText}packages:\n  '@karst/private@1.0.0': {}\n`,
      }),
    /forbidden @karst\//u,
  );
});

check("pins pnpm's fresh-release exception to the exact Karst version", () => {
  const pins = [
    {
      parent: "@floating-ui/dom",
      parentVersion: "1.8.0",
      dependency: "@floating-ui/core",
      version: "1.8.0",
    },
    { parent: "chart.js", parentVersion: "4.5.1", dependency: "@kurkle/color", version: "0.3.4" },
  ];
  assert.equal(
    expectedPnpmProjectPolicy({ packages: ["esbuild"] }, VERSION, pins),
    [
      "packages:",
      "  - .",
      "overrides:",
      `  'solid-js>@solidjs/signals': ${SOLID["@solidjs/signals"]}`,
      "  '@floating-ui/dom@1.8.0>@floating-ui/core': 1.8.0",
      "  'chart.js@4.5.1>@kurkle/color': 0.3.4",
      "packageExtensions:",
      "  '@electric-sql/pglite@0.5.13':",
      "    optionalDependencies:",
      "      ws: 8.22.0",
      "allowBuilds:",
      "  esbuild: true",
      "  '@google/genai': false",
      ...(RELEASE_PATCHES.length === 0
        ? []
        : [
            "patchedDependencies:",
            ...RELEASE_PATCHES.map((patch) =>
              patch.name.startsWith("@")
                ? `  '${patch.name}@${patch.version}': ${patch.path}`
                : `  ${patch.name}@${patch.version}: ${patch.path}`,
            ),
          ]),
      "minimumReleaseAgeExclude:",
      `  - karst@${VERSION}`,
      "",
    ].join("\n"),
  );
});

check("selects supported repository proof toolchain majors", { timeout: 30_000 }, async () => {
  const selected = await assertSelectedToolchain();
  assert.match(selected.npm, /^12\./u);
  assert.match(selected.pnpm, /^12\./u);
  assert.match(selected.node, /^(?:24|26)\./u);
});

function controlChild(output = "") {
  const child = new EventEmitter();
  child.stdout = new EventEmitter();
  child.exitCode = null;
  child.signalCode = null;
  let stdout = output;
  child.stdout.on("data", (chunk) => {
    stdout += String(chunk);
  });
  return { child, output: () => stdout };
}

check("observes complete project control lines across output and process boundaries", async () => {
  const marker = "control: /project/.karst/sockets/control.sock\n";
  const chunked = controlChild("service: running\ncontrol: /other\n");
  const observed = waitForInstalledProjectControl({
    ...chunked,
    marker,
    deadline: Date.now() + 1_000,
  });
  chunked.child.stdout.emit("data", "control: /project/.karst/");
  chunked.child.stdout.emit("data", "sockets/control.sock\n");
  await observed;

  await waitForInstalledProjectControl({
    ...controlChild(`service: running\n${marker}`),
    marker,
    deadline: Date.now() + 1_000,
  });

  const exited = controlChild();
  exited.child.exitCode = 3;
  await assert.rejects(
    waitForInstalledProjectControl({
      ...exited,
      marker,
      deadline: Date.now() + 1_000,
    }),
    /code=3 signal=none/u,
  );

  const failed = controlChild();
  const errorObservation = waitForInstalledProjectControl({
    ...failed,
    marker,
    deadline: Date.now() + 1_000,
  });
  failed.child.emit("error", new Error("spawn refused"));
  await assert.rejects(errorObservation, /spawn refused/u);

  await assert.rejects(
    waitForInstalledProjectControl({
      ...controlChild(),
      marker,
      deadline: Date.now() + 10,
    }),
    /startup deadline/u,
  );
});

check(
  "waits for control before the opening oracle and cleans up oracle failures",
  { timeout: 5_000 },
  async () => {
    const root = await mkdtemp(join(tmpdir(), "karst-installed-startup-readiness-"));
    let running;
    try {
      const projectPath = join(root, "project");
      await mkdir(projectPath);
      const inspectLog = join(root, "inspect.log");
      const eventLog = join(root, "events.log");
      const controlReady = join(root, "control-ready");
      const failStartup = join(root, "fail-startup");
      const localBin = join(projectPath, "karst");
      const reply = `${JSON.stringify({
        ok: true,
        result: { kind: "inspect", status: servedStatus(SERVED_HEAD) },
      })}\n`;
      const source = [
        "#!/usr/bin/env node",
        'import { unlinkSync } from "node:fs";',
        'import { appendFile, mkdir, readFile, writeFile } from "node:fs/promises";',
        'import { createServer } from "node:net";',
        'import { dirname, join } from "node:path";',
        "const command = process.argv[2];",
        "const root = process.cwd();",
        'const controlPath = join(root, ".karst", "sockets", "control.sock");',
        `const inspectLog = ${JSON.stringify(inspectLog)};`,
        `const eventLog = ${JSON.stringify(eventLog)};`,
        `const controlReady = ${JSON.stringify(controlReady)};`,
        `const failStartup = ${JSON.stringify(failStartup)};`,
        `const reply = ${JSON.stringify(reply)};`,
        'if (command !== "start") process.exit(2);',
        "let fail = true;",
        "try { await readFile(failStartup); } catch { fail = false; }",
        "if (fail) {",
        '  process.stdout.write("diagnostic stdout\\n");',
        '  process.stderr.write("diagnostic stderr\\n");',
        "  await new Promise((resolve) => setTimeout(resolve, 20));",
        "  process.exit(7);",
        "}",
        // The socket answers from the start, so an inspection before the marker would be logged.
        "await mkdir(dirname(controlPath), { recursive: true });",
        "try { unlinkSync(controlPath); } catch {}",
        "const server = createServer({ allowHalfOpen: true }, (socket) => {",
        "  socket.once('data', async () => {",
        "    let ready = true;",
        "    try { await readFile(controlReady); } catch { ready = false; }",
        '    await appendFile(inspectLog, ready ? "after\\n" : "before\\n");',
        '    await appendFile(eventLog, "inspect\\n");',
        '    socket.end(ready ? reply : "{\\"ok\\":false}\\n");',
        "  });",
        "});",
        "await new Promise((resolve) => server.listen(controlPath, resolve));",
        'process.stdout.write("service: running\\n");',
        'process.stdout.write("browser: http://127.0.0.1:1/\\n");',
        'const marker = "control: " + controlPath + "\\n";',
        "process.stdout.write(marker.slice(0, Math.floor(marker.length / 2)));",
        "for (let attempt = 0; attempt < 100; attempt += 1) {",
        "  try { await readFile(inspectLog); break; } catch {}",
        "  await new Promise((resolve) => setTimeout(resolve, 5));",
        "}",
        'await writeFile(controlReady, "ready\\n");',
        'await appendFile(eventLog, "marker\\n");',
        "process.stdout.write(marker.slice(Math.floor(marker.length / 2)));",
        "",
      ].join("\n");
      await writeFile(localBin, source, { encoding: "utf8", mode: 0o755 });
      await chmod(localBin, 0o755);
      const executableGuard = await createUnavailableWatchmanGuard(projectPath);
      const observations = [];
      running = await startInstalledProjectService({
        project: { projectPath, localBin },
        repositoryRoot: root,
        executableGuard,
        observer: {
          onSpawn: (value) => {
            observations.push(["spawn", value]);
          },
          onControlReady: (value) => {
            observations.push(["control", value]);
          },
        },
      });
      assert.equal(running.environment.PATH.split(":")[0], executableGuard.binDirectory);
      assert.equal(
        Object.keys(running.environment).some((name) => /^WATCHMAN(?:_|$)/iu.test(name)),
        false,
      );
      assert.deepEqual(await assertUnusedWatchmanGuard(executableGuard), {
        executable: "watchman",
        attempted: false,
      });
      assert.equal(await readFile(inspectLog, "utf8"), "after\n");
      assert.equal(await readFile(eventLog, "utf8"), "marker\ninspect\n");
      assert.equal(running.opening.receipt.head.seq, 4);
      assert.deepEqual(
        observations.map(([kind]) => kind),
        ["spawn", "control"],
      );
      assert.equal(observations[0][1].childPid, running.child.pid);
      assert.equal(observations[0][1].browserUrl, running.browserUrl);
      await stopInstalledProjectService(running);
      running = undefined;

      const customOpening = Object.freeze({ source: "history", head: { seq: 4 } });
      let oracleCalls = 0;
      running = await startInstalledProjectService({
        project: { projectPath, localBin },
        repositoryRoot: root,
        openingOracle: async (value, deadline) => {
          oracleCalls += 1;
          assert.equal(value.project.projectPath, projectPath);
          assert.equal(value.child.exitCode, null);
          assert.ok(deadline > Date.now());
          assert.match(value.log(), /control: .*control\.sock\n/u);
          return customOpening;
        },
      });
      assert.equal(oracleCalls, 1);
      assert.equal(running.opening, customOpening);
      assert.equal(await readFile(inspectLog, "utf8"), "after\n");
      await stopInstalledProjectService(running);
      running = undefined;

      const oracleError = new Error("history opening refused");
      let refusedChild;
      await assert.rejects(
        startInstalledProjectService({
          project: { projectPath, localBin },
          repositoryRoot: root,
          openingOracle: async (value) => {
            refusedChild = value.child;
            assert.match(value.log(), /control: .*control\.sock\n/u);
            throw oracleError;
          },
        }),
        (error) => error === oracleError,
      );
      assert.equal(refusedChild.signalCode, "SIGTERM");
      assert.throws(() => process.kill(refusedChild.pid, 0), { code: "ESRCH" });
      assert.equal(await readFile(inspectLog, "utf8"), "after\n");

      await writeFile(failStartup, "fail\n");
      await assert.rejects(
        startInstalledProjectService({
          project: { projectPath, localBin },
          repositoryRoot: root,
          executableGuard,
        }),
        (error) => {
          assert.match(error.message, /code=7 signal=none/u);
          assert.match(error.message, /stdout=diagnostic stdout/u);
          assert.match(error.message, /stderr=diagnostic stderr/u);
          assert.match(error.cause?.message ?? "", /code=7 signal=none/u);
          return true;
        },
      );
    } finally {
      if (running !== undefined) await stopInstalledProjectService(running);
      await rm(root, { recursive: true, force: true });
    }
  },
);

check("accepts an exact concrete staging inventory", async () => {
  const root = await mkdtemp(join(tmpdir(), "karst-stage-inventory-"));
  try {
    const fixture = await stagingFixture(root);
    const result = await assertStagingInventory(fixture);
    assert.deepEqual(result.files, fixture.manifest.files);
    assert.ok(result.targets.includes("dist/worker.js"));
    assert.ok(result.targets.includes("frozen/asset.js"));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

check("verifies installed exports, workers, declarations, and frozen assets", async () => {
  const root = await mkdtemp(join(tmpdir(), "karst-installed-layout-"));
  try {
    const fixture = await stagingFixture(root);
    fixture.metadata.runtimeAssets[0].digest = sha256(
      await readFile(join(fixture.staging, "frozen/asset.js")),
    );
    const packageRoot = join(root, "project", "node_modules", "karst");
    await mkdir(join(root, "project", "node_modules"), { recursive: true });
    await cp(fixture.staging, packageRoot, { recursive: true });

    const proof = await assertInstalledProductLayout({
      packageRoot,
      manifest: fixture.manifest,
      metadata: fixture.metadata,
    });
    assert.deepEqual(proof.entries, ["dist/bin.js", "dist/worker.js"]);
    assert.deepEqual(proof.exports, ["karst/catalog"]);
    assert.deepEqual(proof.declarations, ["dist/catalog/index.d.ts"]);
    assert.deepEqual(proof.runtimeAssets, ["frozen/asset.js"]);

    await writeFile(join(packageRoot, "frozen/asset.js"), "tampered\n");
    await assert.rejects(
      assertInstalledProductLayout({
        packageRoot,
        manifest: fixture.manifest,
        metadata: fixture.metadata,
      }),
      /runtime asset digest differs/u,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

check("refuses an unadvertised staging file before packing", async () => {
  const root = await mkdtemp(join(tmpdir(), "karst-stage-extra-"));
  try {
    const fixture = await stagingFixture(root, { extraFile: true });
    await assert.rejects(assertStagingInventory(fixture), /inventory differs/u);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

check("refuses a concrete export or worker target absent from files", async () => {
  const root = await mkdtemp(join(tmpdir(), "karst-stage-target-"));
  try {
    const fixture = await stagingFixture(root);
    fixture.manifest.files = fixture.manifest.files.filter((path) => path !== "dist/worker.js");
    fixture.metadata.files = fixture.metadata.files.filter((row) => row.path !== "dist/worker.js");
    await rm(join(fixture.staging, "dist/worker.js"));
    await assert.rejects(assertStagingInventory(fixture), /advertised release target is absent/u);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

check(
  "accepts a manifest directory entry over the per-file metadata roster and packs it",
  async () => {
    const root = await mkdtemp(join(tmpdir(), "karst-stage-directory-"));
    try {
      const fixture = await stagingFixture(root, { directoryEntry: true });
      assert.ok(fixture.manifest.files.includes("dist/catalog"));
      const packed = await packStagingOnce({ ...fixture, archiveDirectory: join(root, "archive") });
      assert.ok(packed.files.includes("dist/catalog/index.js"));
      assert.ok(packed.files.includes("dist/catalog/index.d.ts"));
      assert.ok(!packed.files.includes("dist/catalog"));
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
);

check("refuses a staged file whose bytes differ from its release metadata digest", async () => {
  const root = await mkdtemp(join(tmpdir(), "karst-stage-digest-"));
  try {
    const fixture = await stagingFixture(root);
    await writeFile(join(fixture.staging, "dist/worker.js"), "export const changed = 1;\n");
    await assert.rejects(
      assertStagingInventory(fixture),
      /staging file digest differs from release metadata: dist\/worker\.js/u,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

check("refuses a staged file no manifest files entry covers", async () => {
  const root = await mkdtemp(join(tmpdir(), "karst-stage-uncovered-"));
  try {
    const fixture = await stagingFixture(root);
    fixture.manifest.files = fixture.manifest.files.filter((path) => path !== "frozen/asset.js");
    await assert.rejects(
      assertStagingInventory(fixture),
      /staging file is absent from manifest files: frozen\/asset\.js/u,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

check("packs the verified staging directory once and binds its archive integrity", async () => {
  const root = await mkdtemp(join(tmpdir(), "karst-stage-pack-"));
  try {
    const fixture = await stagingFixture(root);
    const packed = await packStagingOnce({ ...fixture, archiveDirectory: join(root, "archive") });
    assert.match(packed.integrity, /^sha512-/u);
    assert.equal((await readFile(packed.archive)).byteLength > 0, true);
    assert.deepEqual(packed.files, fixture.manifest.files);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

check("binds staging identity to one clean committed repository", async () => {
  const root = await mkdtemp(join(tmpdir(), "karst-clean-origin-"));
  try {
    const repository = await repositoryFixture(root);
    const fixture = await stagingFixture(root, {
      commit: repository.commit,
      version: repository.version,
    });
    const release = await assertCleanReleaseOrigin({
      repositoryRoot: repository.repositoryRoot,
      staging: fixture.staging,
    });
    assert.equal(release.head, repository.commit);
    assert.equal(release.manifest.version, repository.version);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

check("refuses dirty, mismatched, and checkout-contained staging", async () => {
  const root = await mkdtemp(join(tmpdir(), "karst-origin-refusal-"));
  try {
    const repository = await repositoryFixture(root);
    const fixture = await stagingFixture(root, {
      commit: repository.commit,
      version: repository.version,
    });
    await writeFile(join(repository.repositoryRoot, "dirty.txt"), "dirty\n");
    await assert.rejects(
      assertCleanReleaseOrigin({
        repositoryRoot: repository.repositoryRoot,
        staging: fixture.staging,
      }),
      /clean committed tree/u,
    );
    await rm(join(repository.repositoryRoot, "dirty.txt"));
    fixture.metadata.commit = "f".repeat(40);
    await writeFile(
      join(fixture.staging, "release-metadata.json"),
      `${JSON.stringify(fixture.metadata)}\n`,
    );
    await assert.rejects(
      assertCleanReleaseOrigin({
        repositoryRoot: repository.repositoryRoot,
        staging: fixture.staging,
      }),
      /differs from the clean selected HEAD/u,
    );
    const inside = await stagingFixture(repository.repositoryRoot, {
      commit: repository.commit,
      version: repository.version,
    });
    await assert.rejects(
      assertCleanReleaseOrigin({
        repositoryRoot: repository.repositoryRoot,
        staging: inside.staging,
      }),
      /outside the selected Karst checkout/u,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

check(
  "restarts Verdaccio on loopback with the same explicit storage",
  { timeout: 30_000 },
  async () => {
    const root = await mkdtemp(join(tmpdir(), "karst-registry-restart-test-"));
    let registry;
    try {
      registry = await startLoopbackRegistry({ proofRoot: join(root, "proof") });
      const firstUrl = registry.registryUrl;
      const storage = registry.storage;
      assert.equal((await fetch(new URL("-/ping", firstUrl))).ok, true);
      const restartedUrl = await registry.restart();
      assert.equal(restartedUrl, firstUrl);
      assert.equal(registry.storage, storage);
      assert.equal((await fetch(new URL("-/ping", restartedUrl))).ok, true);
    } finally {
      if (registry !== undefined) await registry.stop();
      await rm(root, { recursive: true, force: true });
    }
  },
);

check(
  "installs and load-probes the selected Linux x64 glibc native closure",
  { timeout: 120_000 },
  async () => {
    const root = await mkdtemp(join(tmpdir(), "karst-native-archive-test-"));
    let registry;
    try {
      const fixture = await stagingFixture(root, {
        dependencies: { esbuild: "0.28.1", "@tailwindcss/oxide": "4.3.2", lightningcss: "1.32.0" },
        optionalDependencies: { bufferutil: "4.1.0", "utf-8-validate": "6.0.6" },
      });
      const proofRoot = join(root, "proof");
      registry = await startLoopbackRegistry({ proofRoot });
      const packed = await packStagingOnce({
        ...fixture,
        archiveDirectory: join(proofRoot, "archive"),
      });
      const result = await probeNativeArchive({
        archive: packed.archive,
        proofRoot,
        manifest: fixture.manifest,
        metadata: fixture.metadata,
        registryUrl: registry.registryUrl,
      });
      assert.deepEqual(result.nativePackages, [
        "esbuild",
        "@esbuild/linux-x64",
        "@tailwindcss/oxide",
        "@tailwindcss/oxide-linux-x64-gnu",
        "lightningcss",
        "lightningcss-linux-x64-gnu",
        "bufferutil",
        "utf-8-validate",
      ]);
    } finally {
      if (registry !== undefined) await registry.stop();
      await rm(root, { recursive: true, force: true });
    }
  },
);

check(
  "publishes once, retains only synthesized latest, acquires exactly, and survives restart",
  { timeout: 60_000 },
  async () => {
    const root = await mkdtemp(join(tmpdir(), "karst-registry-proof-test-"));
    let registry;
    try {
      const repository = await repositoryFixture(root, "registry fixture");
      const fixture = await stagingFixture(root, {
        commit: repository.commit,
        version: repository.version,
      });
      const release = await assertCleanReleaseOrigin({
        repositoryRoot: repository.repositoryRoot,
        staging: fixture.staging,
      });
      const proofRoot = join(root, "proof");
      registry = await startLoopbackRegistry({ proofRoot });
      const packed = await packStagingOnce({
        ...fixture,
        archiveDirectory: join(proofRoot, "archive"),
      });
      const receipt = await publishExactArchive({ registry, proofRoot, release, packed });
      assert.equal(receipt.archiveIntegrity, packed.integrity);
      assert.deepEqual(receipt.distTags, { latest: repository.version });
      assert.deepEqual(receipt.removedDistTags, [`karst-dev-g${repository.commit}`, "latest"]);
      assert.equal(receipt.tagPolicy, "verdaccio-synthesized-latest-v1");
      assert.equal(receipt.version, repository.version);
      assert.match(receipt.storageIdentity, /^sha256:[0-9a-f]{64}$/u);
      await assert.rejects(
        publishExactArchive({ registry, proofRoot, release, packed }),
        /already published/u,
      );
    } finally {
      if (registry !== undefined) await registry.stop();
      await rm(root, { recursive: true, force: true });
    }
  },
);
