import { execFile, spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { createRequire } from "node:module";
import { createConnection, createServer } from "node:net";
import {
  chmod,
  copyFile,
  cp,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readlink,
  readdir,
  realpath,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { readFileSync } from "node:fs";
import { basename, delimiter, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import {
  SOLID_ECOSYSTEM as SOLID,
  RELEASE_PATCHES,
} from "../../packages/catalog/src/solid-ecosystem.gen.ts";
import {
  releaseResolutionEnvironment,
  resolutionCutoffOf,
} from "../../packages/cli/src/release-resolution.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
export const DEFAULT_REPOSITORY_ROOT = resolve(HERE, "../..");
const requireFromRepository = createRequire(join(DEFAULT_REPOSITORY_ROOT, "package.json"));
const { parse: parseYaml } = requireFromRepository("yaml");
const FULL_COMMIT = /^[0-9a-f]{40}$/u;
const EXACT_RELEASE_VERSION = /^0\.0\.0-dev\.g([0-9a-f]{40})$/u;
const EXACT_PACKAGE_VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/u;
const SHA512_INTEGRITY = /^sha512-[A-Za-z0-9+/]+={0,2}$/u;
const SUPPORTED_NPM_MAJOR = "12";
const SUPPORTED_PNPM_MAJOR = "12";
const NPM_MANIFEST_PATH = join(DEFAULT_REPOSITORY_ROOT, "node_modules", "npm", "package.json");
const PNPM_MANIFEST_PATH = join(DEFAULT_REPOSITORY_ROOT, "node_modules", "pnpm", "package.json");
const SUPPORTED_NPM = JSON.parse(readFileSync(NPM_MANIFEST_PATH, "utf8")).version;
const SUPPORTED_PNPM = JSON.parse(readFileSync(PNPM_MANIFEST_PATH, "utf8")).version;
// The release is assembled from this checkout's HEAD, so its control protocol revision is this one.
const PROJECT_CONTROL_REVISION = Number(
  readFileSync(
    join(DEFAULT_REPOSITORY_ROOT, "packages/project-service/src/control-protocol.ts"),
    "utf8",
  ).match(/^export const PROJECT_CONTROL_REVISION = (\d+) as const;$/mu)?.[1],
);
const BUBBLEWRAP = "/usr/bin/bwrap";
const PACKAGE_NAME = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/u;
const PROJECT_LOCKFILES = Object.freeze({ npm: "package-lock.json", pnpm: "pnpm-lock.yaml" });
const PROJECT_MANAGERS = Object.freeze({ npm: SUPPORTED_NPM, pnpm: SUPPORTED_PNPM });
const NATIVE_PROJECT_SPECIFIERS = Object.freeze([
  "solid-js",
  "karst/auth",
  "karst/catalog",
  "karst/db",
  "karst/storage",
]);
const NATIVE_PROBES = Object.freeze([
  Object.freeze({
    wrapper: "esbuild",
    platformPackage: "@esbuild/linux-x64",
    binary: "bin/esbuild",
    exportName: "build",
    binaryVersion: true,
  }),
  Object.freeze({
    wrapper: "@tailwindcss/oxide",
    platformPackage: "@tailwindcss/oxide-linux-x64-gnu",
    binary: "tailwindcss-oxide.linux-x64-gnu.node",
    exportName: "Scanner",
    binaryVersion: false,
  }),
  Object.freeze({
    wrapper: "lightningcss",
    platformPackage: "lightningcss-linux-x64-gnu",
    binary: "lightningcss.linux-x64-gnu.node",
    exportName: "transform",
    binaryVersion: false,
  }),
  Object.freeze({
    wrapper: "bufferutil",
    platformPackage: "bufferutil",
    binary: "prebuilds/linux-x64/bufferutil.node",
    exportName: "mask",
    binaryVersion: false,
    nativeAddon: true,
  }),
  Object.freeze({
    wrapper: "utf-8-validate",
    platformPackage: "utf-8-validate",
    binary: "prebuilds/linux-x64/utf-8-validate.node",
    exportName: null,
    binaryVersion: false,
    nativeAddon: true,
  }),
]);

const compare = (left, right) => Buffer.compare(Buffer.from(left), Buffer.from(right));
const sortedUnique = (values) => [...new Set(values)].sort(compare);
const normalize = (path) => path.replaceAll("\\", "/");

function sha256(bytes) {
  return `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
}

/** The service's sockets; a directory too long for a socket address binds under the temp root. */
function installedSocketsDirectory(projectPath) {
  const directory = join(projectPath, ".karst", "sockets");
  if (Buffer.byteLength(join(directory, "control.sock")) <= 107) return directory;
  const digest = createHash("sha256").update(projectPath).digest("hex");
  return join("/tmp", `t${process.getuid()}-${digest}`, "sockets");
}

function sha512(bytes) {
  return `sha512-${createHash("sha512").update(bytes).digest("base64")}`;
}

function asError(error) {
  return error instanceof Error ? error : new Error(String(error));
}

async function runProofStage(onStage, name, work) {
  const started = Date.now();
  onStage?.(frozen({ name, state: "started" }));
  try {
    const value = await work();
    onStage?.(frozen({ name, state: "passed", durationMs: Date.now() - started }));
    return value;
  } catch (error) {
    onStage?.(
      frozen({
        name,
        state: "failed",
        durationMs: Date.now() - started,
        diagnostic: asError(error).message,
      }),
    );
    throw error;
  }
}

function frozen(value) {
  return Object.freeze(value);
}

function canonicalJson(value, seen = new Set()) {
  if (value === null || typeof value === "string" || typeof value === "boolean") {
    return JSON.stringify(value);
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new TypeError("canonical JSON numbers must be finite");
    return JSON.stringify(value);
  }
  if (typeof value !== "object" || seen.has(value)) {
    throw new TypeError("canonical JSON accepts only acyclic JSON values");
  }
  seen.add(value);
  try {
    if (Array.isArray(value)) {
      return `[${value.map((entry) => canonicalJson(entry, seen)).join(",")}]`;
    }
    return `{${Object.keys(value)
      .sort()
      .map((key) => {
        if (value[key] === undefined) throw new TypeError(`canonical JSON key ${key} is undefined`);
        return `${JSON.stringify(key)}:${canonicalJson(value[key], seen)}`;
      })
      .join(",")}}`;
  } finally {
    seen.delete(value);
  }
}

export function nativeProjectSource() {
  return [
    'import { createSignal } from "solid-js";',
    'import { Button } from "karst/catalog";',
    'import "./app.css";',
    "",
    'type AuthAuthority = typeof import("karst/auth").currentUser;',
    'type DatabaseAuthority = typeof import("karst/db").drizzle;',
    'type StorageAuthority = typeof import("karst/storage").Storage;',
    "type SelectedAuthorities = readonly [AuthAuthority, DatabaseAuthority, StorageAuthority];",
    "",
    "export default function App() {",
    "  const [count, setCount] = createSignal(0);",
    "  const selectedAuthorities: SelectedAuthorities | null = null;",
    "  return (",
    '    <main class="min-h-screen p-8">',
    "      <h1>Karst standalone distribution</h1>",
    "      <Button onClick={() => setCount(count() + 1)}>Count: {count()}</Button>",
    '      <span hidden>{selectedAuthorities === null ? "interfaces-ready" : "interfaces-bound"}</span>',
    "    </main>",
    "  );",
    "}",
    "",
  ].join("\n");
}

function typescriptHelperSource() {
  return [
    "export function standaloneHelper(value: string): string {",
    "  return value;",
    "}",
    "",
  ].join("\n");
}

function typescriptSchemaSource(additive = false) {
  return [
    additive
      ? 'import { collection } from "karst/db";\nexport const Todo = collection("todo", { title: { type: "text", required: true }, note: { type: "text" } });'
      : 'import { collection } from "karst/db";\nexport const Todo = collection("todo", { title: { type: "text", required: true } });',
    "",
  ].join("\n");
}

function typescriptServerSource() {
  return [
    '"use server";',
    'import { standaloneHelper } from "./standalone-helper";',
    "",
    "export function greeting(name: string): string {",
    "  return standaloneHelper(name);",
    "}",
    "",
  ].join("\n");
}

function databaseServerSource(additive, label) {
  return [
    '"use server";',
    '"use esm";',
    'import { eq } from "drizzle-orm";',
    'import { drizzle } from "karst/db";',
    'import { todo } from "karst/db/schema";',
    'import { standaloneHelper } from "./standalone-helper";',
    "",
    "export function installedServerRevision(): string {",
    `  return standaloneHelper(${JSON.stringify(label)});`,
    "}",
    "export function insertTodo(id: string, title: string" +
      (additive ? ", note: string" : "") +
      "): any {",
    `  return drizzle.insert(todo).values({ id, title${additive ? ", note" : ""} });`,
    "}",
    "export function updateTodo(id: string, title: string): any {",
    "  return drizzle.update(todo).set({ title }).where(eq(todo.id, id));",
    "}",
    ...(additive
      ? [
          "export function updateTodoNote(id: string, note: string): any {",
          "  return drizzle.update(todo).set({ note }).where(eq(todo.id, id));",
          "}",
        ]
      : []),
    "export function listTodos(): any {",
    additive
      ? "  return drizzle.select({ id: todo.id, title: todo.title, note: todo.note }).from(todo).orderBy(todo.id);"
      : "  return drizzle.select({ id: todo.id, title: todo.title }).from(todo).orderBy(todo.id);",
    "}",
    "",
  ].join("\n");
}

/** The installed proof's one server module. Its functions are served at `<this path>/<name>`. */
const PROOF_SERVER_MODULE = "src/ops.server.ts";

export const DEFAULT_INSTALLED_PROJECT_PROOF = "no-database-server";

export function installedProjectProofFixture(kind = DEFAULT_INSTALLED_PROJECT_PROOF) {
  if (kind !== "no-database-server" && kind !== "database") {
    throw new TypeError("installed project proof must be no-database-server or database");
  }
  const sources = [
    frozen({ path: "src/standalone-helper.ts", source: typescriptHelperSource() }),
    ...(kind === "database"
      ? [frozen({ path: "src/schema.ts", source: typescriptSchemaSource() })]
      : []),
    frozen({ path: PROOF_SERVER_MODULE, source: typescriptServerSource() }),
  ];
  return frozen({
    kind,
    database: kind === "database" ? "pglite" : "absent",
    sources: frozen(sources),
  });
}

function sourceOnlyProjectSource(label) {
  return [
    'import { standaloneHelper } from "./standalone-helper";',
    'import "./app.css";',
    "",
    "export default function App() {",
    `  return <main class="min-h-screen p-8">{standaloneHelper(${JSON.stringify(label)})}</main>;`,
    "}",
    "",
  ].join("\n");
}

function foreignEcosystemProjectSource(value = 7) {
  return [
    'import { useLocation } from "@solidjs/router";',
    'import "./app.css";',
    "",
    "export function routeHook() { return useLocation; }",
    `function value(): number { return ${value}; }`,
    "export default function App() { return <main>{value()}</main>; }",
    "",
  ].join("\n");
}

function projectStyleSource() {
  return '@import "tailwindcss";\n\nmain {\n  color: red;\n}\n';
}

export function assertNativeProjectBuild({ source, typesCode, buildCode, outputs }) {
  for (const specifier of NATIVE_PROJECT_SPECIFIERS) {
    if (!source.includes(JSON.stringify(specifier))) {
      throw new TypeError(`native source is missing selected project interface ${specifier}`);
    }
  }
  if (typesCode !== 0) throw new TypeError("native project types generation failed");
  if (buildCode !== 0) throw new TypeError("native build failed");
  const inventory = sortedUnique(outputs.map(normalize));
  if (
    !inventory.some((path) => path === "index.html" || path.endsWith("/index.html")) ||
    !inventory.some((path) => path.endsWith(".js")) ||
    !inventory.some((path) => path.endsWith(".css"))
  ) {
    throw new TypeError("native build output is incomplete");
  }
  return frozen({
    specifiers: NATIVE_PROJECT_SPECIFIERS,
    outputs: frozen(inventory),
  });
}

export function installedProjectRefusalSince(text, baseline = "") {
  if (typeof text !== "string" || typeof baseline !== "string") {
    throw new TypeError("installed project refusal input is invalid");
  }
  const diagnostics = (value) =>
    value
      .split(/\r?\n/u)
      .filter((line) => /(?:^|stdout=|stderr=)diagnostic: KST_[A-Z0-9_]+:/u.test(line))
      .map((line) => line.slice(line.indexOf("diagnostic: ")));
  const retained = diagnostics(baseline);
  for (const diagnostic of diagnostics(text)) {
    const prior = retained.indexOf(diagnostic);
    if (prior >= 0) retained.splice(prior, 1);
    else return diagnostic;
  }
  return null;
}

function sameAcceptedHead(left, right) {
  return (
    left?.sessionId === right?.sessionId &&
    left?.walEpoch === right?.walEpoch &&
    left?.seq === right?.seq &&
    left?.projectId === right?.projectId
  );
}

/**
 * The served receipt of a control `inspect` status whose saved, synchronized, delivered, active
 * and promoted revisions are one accepted head; throws otherwise.
 */
export function assertServedProjectStatus(status) {
  const {
    session,
    saved,
    acknowledgement,
    sourceSynchronization: source,
    delivery,
    application,
    promotion,
  } = status;
  if (
    session.kind !== "accepted" ||
    saved.kind !== "captured" ||
    acknowledgement.kind !== "present" ||
    source.kind !== "synchronized" ||
    delivery.kind !== "served" ||
    application.kind !== "active" ||
    promotion.kind !== "served" ||
    promotion.availability !== "active" ||
    status.correspondence !== "synchronized" ||
    status.bindingPhase !== "synced" ||
    status.bindingMode !== "filesystem-writer"
  ) {
    throw new TypeError("project inspection is not active and served");
  }
  for (const [label, served] of [
    ["source", source],
    ["delivery", delivery],
    ["application", application],
    ["promotion", promotion],
  ]) {
    if (!sameAcceptedHead(served.acceptedHead, session.head)) {
      throw new TypeError(`project inspection ${label} head differs from the accepted head`);
    }
  }
  if (
    acknowledgement.acknowledgement.generation !== source.generation ||
    saved.revision.contentId !== source.contentId
  ) {
    throw new TypeError("project inspection saved and synchronized source identities differ");
  }
  if (
    application.publicationRef !== promotion.publicationRef ||
    application.versionId !== promotion.versionId
  ) {
    throw new TypeError("project inspection active and served publication identities differ");
  }
  const { sessionId, walEpoch, seq, projectId } = session.head;
  return frozen({
    head: frozen({ sessionId, walEpoch, seq, projectId }),
    generation: saved.revision.generation,
    contentId: saved.revision.contentId,
    publicationRef: application.publicationRef,
    versionId: application.versionId,
  });
}

/** Throws unless `karst inspect` output shows `receipt`'s running, accepted and active revision. */
export function assertInspectionShowsReceipt(text, receipt) {
  const { sessionId, walEpoch, seq, projectId } = receipt.head;
  const head = `sessionId=${sessionId} epoch=${walEpoch} seq=${seq} projectId=${projectId}`;
  const lines = text.split(/\r?\n/u);
  if (
    !lines.includes("service: running") ||
    !lines.includes(`session: accepted ${head}`) ||
    !lines.some((line) =>
      line.startsWith(
        `application: active accepted={${head}} publication=${receipt.publicationRef} version=${receipt.versionId} `,
      ),
    )
  ) {
    throw new TypeError(`karst inspect does not show the served revision seq ${seq}: ${text}`);
  }
}

export function assertInstalledNativeEditTransition({
  opening,
  successor,
  composition,
  watchmanGuard,
}) {
  if (
    opening?.head?.sessionId !== successor?.head?.sessionId ||
    opening?.head?.walEpoch !== successor?.head?.walEpoch
  ) {
    throw new TypeError("installed native edit changed session or WAL epoch");
  }
  if (!Number.isSafeInteger(opening?.head?.seq) || successor?.head?.seq !== opening.head.seq + 1) {
    throw new TypeError("installed native edit did not produce one exact accepted successor");
  }
  if (
    !Number.isSafeInteger(opening?.generation) ||
    !Number.isSafeInteger(successor?.generation) ||
    successor.generation <= opening.generation
  ) {
    throw new TypeError("installed native edit did not advance the saved workspace generation");
  }
  if (
    opening.contentId === successor.contentId ||
    opening.head.projectId === successor.head.projectId ||
    opening.publicationRef === successor.publicationRef ||
    opening.versionId === successor.versionId
  ) {
    throw new TypeError(
      "installed native edit did not change accepted content and publication identity",
    );
  }
  const commit = releaseCommit(composition?.karstVersion);
  if (
    commit !== composition?.commit ||
    !SHA512_INTEGRITY.test(composition?.archiveIntegrity ?? "") ||
    typeof composition?.installedAuthorityIdentity !== "string" ||
    composition.installedAuthorityIdentity === ""
  ) {
    throw new TypeError("installed native edit has no exact immutable release composition");
  }
  if (watchmanGuard?.executable !== "watchman" || watchmanGuard.attempted !== false) {
    throw new TypeError("installed native edit attempted an external Watchman executable");
  }
  return frozen({
    observer: "chokidar@5.0.0-fixed-production-composition",
    from: frozen({
      head: opening.head,
      generation: opening.generation,
      contentId: opening.contentId,
    }),
    to: frozen({
      head: successor.head,
      generation: successor.generation,
      contentId: successor.contentId,
    }),
    composition: frozen({
      karstVersion: composition.karstVersion,
      commit: composition.commit,
      archiveIntegrity: composition.archiveIntegrity,
      installedAuthorityIdentity: composition.installedAuthorityIdentity,
    }),
    externalWatchman: watchmanGuard,
  });
}

const INSTALLED_DATABASE_STEPS = Object.freeze([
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
]);

/** Bind the installed database journey to one worker, one cleanup, and durable remaining rows. */
export function assertInstalledDatabaseJourney(input) {
  if (
    !Array.isArray(input?.steps) ||
    input.steps.length !== INSTALLED_DATABASE_STEPS.length ||
    input.steps.some(
      (step, index) =>
        step?.name !== INSTALLED_DATABASE_STEPS[index] ||
        !Number.isSafeInteger(step.durationMs) ||
        step.durationMs < 0 ||
        !Number.isSafeInteger(step.accepted?.head?.seq),
    )
  ) {
    throw new TypeError("installed database journey steps are incomplete or out of order");
  }
  const first = input.steps[0].worker;
  const workerIdentity = (worker) =>
    JSON.stringify({
      processId: worker?.processId,
      incarnation: worker?.incarnation,
      dataDirectoryIdentity: worker?.dataDirectoryIdentity,
    });
  if (
    !Number.isSafeInteger(first?.processId) ||
    first.processId <= 0 ||
    !Number.isSafeInteger(first?.incarnation) ||
    first.incarnation <= 0 ||
    input.steps.slice(0, -1).some((step) => workerIdentity(step.worker) !== workerIdentity(first))
  ) {
    throw new TypeError("installed database journey did not retain one PGlite worker");
  }
  const restartedWorker = input.steps.at(-1).worker;
  if (
    !Number.isSafeInteger(restartedWorker?.processId) ||
    restartedWorker.processId <= 0 ||
    !Number.isSafeInteger(restartedWorker?.incarnation) ||
    restartedWorker.incarnation <= 0 ||
    restartedWorker.dataDirectoryIdentity !== first.dataDirectoryIdentity
  ) {
    throw new TypeError(
      "installed database restart did not retain the exact PGlite data directory",
    );
  }
  const cleanup = input.cleanup;
  if (
    cleanup?.requestedBy !== "mcp" ||
    cleanup.confirmedBy !== "installed-cli" ||
    cleanup.outcome !== "completed" ||
    cleanup.deletedField !== "note" ||
    typeof cleanup.planId !== "string" ||
    cleanup.planId.length === 0 ||
    typeof cleanup.operationId !== "string" ||
    !/^dbc1_b3:[0-9a-f]{32}$/u.test(cleanup.operationId) ||
    !Array.isArray(cleanup.blockingRevisions) ||
    cleanup.blockingRevisions.length !== 0
  ) {
    throw new TypeError(
      "installed database cleanup was not requested by MCP and confirmed by the installed human CLI",
    );
  }
  const rows = (value, label) => {
    if (
      !Array.isArray(value) ||
      value.length < 2 ||
      value.some(
        (row) =>
          row === null ||
          typeof row !== "object" ||
          typeof row.id !== "string" ||
          typeof row.title !== "string",
      )
    ) {
      throw new TypeError(`installed database ${label} rows are invalid`);
    }
    return value;
  };
  const before = rows(input.beforeCleanupRows, "before-cleanup");
  const after = rows(input.afterCleanupRows, "after-cleanup");
  const restarted = rows(input.afterRestartRows, "restart");
  if (
    !before.every((row) => typeof row.note === "string") ||
    before[0].title !== "updated while removed" ||
    before[0].note !== "preserved" ||
    before[1].title !== "written by removal revision" ||
    before[1].note !== "written after revert" ||
    after.some((row) => Object.hasOwn(row, "note")) ||
    after[0].title !== "updated while removed" ||
    after[1].title !== "updated after cleanup" ||
    JSON.stringify(after.map((row) => row.id)) !== JSON.stringify(before.map((row) => row.id))
  ) {
    throw new TypeError("installed database cleanup did not preserve rows while deleting note");
  }
  if (JSON.stringify(restarted) !== JSON.stringify(after)) {
    throw new TypeError("installed database restart changed remaining database rows");
  }
  const redeclared = input.postCleanupRedeclareRows;
  if (
    !Array.isArray(redeclared) ||
    JSON.stringify(redeclared.map((row) => row?.id)) !==
      JSON.stringify(after.map((row) => row.id)) ||
    redeclared.some((row) => row.note !== null)
  ) {
    throw new TypeError("installed database post-cleanup redeclare brought cleaned values back");
  }
  return frozen({
    steps: frozen(
      input.steps.map((step) => frozen({ ...step, worker: frozen({ ...step.worker }) })),
    ),
    worker: frozen({ ...first }),
    engineOpenCount: new Set(input.steps.map((step) => workerIdentity(step.worker))).size,
    beforeCleanupRows: frozen(before.map((row) => frozen({ ...row }))),
    afterCleanupRows: frozen(after.map((row) => frozen({ ...row }))),
    afterRestartRows: frozen(restarted.map((row) => frozen({ ...row }))),
    cleanup: frozen({ ...cleanup, blockingRevisions: frozen([...cleanup.blockingRevisions]) }),
    postCleanupRedeclareRows: frozen(redeclared.map((row) => frozen({ ...row }))),
  });
}

/** Validate one attachment against the exact accepted head without exposing its credential. */
export function assertInstalledAgentAttachment(attached, accepted) {
  const attachment =
    attached?.ok === true && attached.result?.kind === "attachment"
      ? attached.result.attachment
      : undefined;
  let sameHead = false;
  try {
    sameHead = canonicalJson(attachment?.acceptedHead) === canonicalJson(accepted?.head);
  } catch {
    // Invalid attachment metadata is reported through the credential-free refusal below.
  }
  if (
    typeof attachment?.credential !== "string" ||
    attachment.credential.length === 0 ||
    !sameHead
  ) {
    const outcome =
      attached?.ok === true
        ? attached.result?.kind === "attachment"
          ? "attachment-head-mismatch"
          : "unexpected-success"
        : `refused ${attached?.error?.code ?? "without a code"} ${attached?.error?.reason ?? ""}`.trimEnd();
    throw new TypeError(`installed project agent attachment is invalid (${outcome})`);
  }
  return attachment.credential;
}

// The proof source imports `@solidjs/router`; the installed service wraps every publication's
// entry in the generated `karst/helm` root, which requests it too.
const INSTALLED_PUBLICATION_SPECIFIERS = frozen(["@solidjs/router", "karst/helm"]);

export function assertEcosystemPublicationBytes({
  receipt,
  candidate,
  files,
  servedBytes,
  expectedSpecifiers = INSTALLED_PUBLICATION_SPECIFIERS,
}) {
  const compilerInputs = receipt?.compilerInputs;
  const specifiers = compilerInputs?.sortedRequestedSpecifiers;
  if (
    !Array.isArray(specifiers) ||
    JSON.stringify(specifiers) !== JSON.stringify(expectedSpecifiers)
  ) {
    throw new TypeError(
      `publication did not request the exact ecosystem specifiers: expected ${JSON.stringify(expectedSpecifiers)}, requested ${JSON.stringify(specifiers)}`,
    );
  }
  const candidateDigest = compilerInputs.ecosystemCandidateDigest;
  const moduleHash = compilerInputs.ecosystemModuleHash;
  const moduleUrl = compilerInputs.ecosystemModuleUrl;
  if (
    typeof candidateDigest !== "string" ||
    typeof moduleHash !== "string" ||
    typeof moduleUrl !== "string" ||
    candidate?.ecosystemCandidateDigest !== candidateDigest ||
    candidate?.ecosystemModuleHash !== moduleHash ||
    candidate?.ecosystemModuleUrl !== moduleUrl ||
    JSON.stringify(candidate?.sortedRequestedSpecifiers) !== JSON.stringify(specifiers)
  ) {
    throw new TypeError(
      "accepted ecosystem candidate identity differs from the publication receipt",
    );
  }
  const file = files.find((entry) => entry.digest === moduleHash && entry.servedPath === moduleUrl);
  if (
    file === undefined ||
    (file.encoding !== "base64" && file.encoding !== "utf8") ||
    typeof file.content !== "string" ||
    typeof candidate.bytesBase64 !== "string"
  ) {
    throw new TypeError("publication has no exact ecosystem module");
  }
  const candidateBytes = Buffer.from(candidate.bytesBase64, "base64");
  const publishedBytes =
    file.encoding === "base64" ? Buffer.from(file.content, "base64") : Buffer.from(file.content);
  const observedServedBytes = Buffer.from(servedBytes);
  if (!candidateBytes.equals(publishedBytes) || !candidateBytes.equals(observedServedBytes)) {
    throw new TypeError("acquired, published, and served ecosystem bytes differ");
  }
  return frozen({
    candidateDigest,
    moduleHash,
    moduleUrl,
    specifiers: frozen([...specifiers]),
    byteDigest: sha256(candidateBytes),
  });
}

export function assertStylesheetPublicationBytes({ receipt, files, servedBytes }) {
  const graph = receipt?.stylesheetGraph;
  if (
    typeof graph?.compileInputId !== "string" ||
    typeof graph?.artifactId !== "string" ||
    typeof graph?.cssDigest !== "string"
  ) {
    throw new TypeError("publication has no complete stylesheet graph identity");
  }
  const file = files.find((entry) => entry.digest === graph.cssDigest);
  if (
    file === undefined ||
    (file.encoding !== "base64" && file.encoding !== "utf8") ||
    typeof file.content !== "string"
  ) {
    throw new TypeError("publication has no exact stylesheet bytes");
  }
  const publishedBytes =
    file.encoding === "base64" ? Buffer.from(file.content, "base64") : Buffer.from(file.content);
  if (!publishedBytes.equals(Buffer.from(servedBytes))) {
    throw new TypeError("published and served stylesheet bytes differ");
  }
  return frozen({
    compileInputId: graph.compileInputId,
    artifactId: graph.artifactId,
    cssDigest: graph.cssDigest,
    byteDigest: sha256(publishedBytes),
  });
}

export function assertExactNativeAuthority({ expected, installed, locked }) {
  const canonical = (rows, label) => {
    if (
      !Array.isArray(rows) ||
      rows.some(
        (row) =>
          typeof row?.name !== "string" ||
          typeof row?.version !== "string" ||
          !EXACT_PACKAGE_VERSION.test(row.version),
      )
    ) {
      throw new TypeError(`${label} native identities are invalid`);
    }
    const selected = rows
      .map(({ name, version }) => frozen({ name, version }))
      .sort((left, right) =>
        compare(`${left.name}@${left.version}`, `${right.name}@${right.version}`),
      );
    if (selected.some((row, index) => index > 0 && selected[index - 1].name === row.name)) {
      throw new TypeError(`${label} native identities are duplicated`);
    }
    return selected;
  };
  const wanted = canonical(expected, "expected");
  const actual = canonical(installed, "installed");
  const lock = canonical(locked, "locked");
  if (JSON.stringify(actual) !== JSON.stringify(wanted)) {
    throw new TypeError("installed native identity differs from the release authority");
  }
  if (JSON.stringify(lock) !== JSON.stringify(wanted)) {
    throw new TypeError("project lock has no exact native identity roster");
  }
  return frozen(wanted);
}

export function releaseCommit(version) {
  const match = EXACT_RELEASE_VERSION.exec(version);
  if (match === null)
    throw new TypeError("release version must contain one full immutable git commit");
  return match[1];
}

export function temporaryDistTag(commit) {
  if (!FULL_COMMIT.test(commit))
    throw new TypeError("temporary tag requires a full lowercase git commit");
  return `karst-dev-g${commit}`;
}

export function karstAcquisitionSpecifier(version) {
  releaseCommit(version);
  return `karst@${version}`;
}

export function assertLoopbackRegistry(registryUrl) {
  let parsed;
  try {
    parsed = new URL(registryUrl);
  } catch {
    throw new TypeError("registry URL is invalid");
  }
  if (parsed.protocol !== "http:" || parsed.hostname !== "127.0.0.1") {
    throw new TypeError("registry must be plain HTTP on numeric IPv4 loopback");
  }
  if (
    parsed.username !== "" ||
    parsed.password !== "" ||
    parsed.search !== "" ||
    parsed.hash !== ""
  ) {
    throw new TypeError("registry URL must not contain credentials, query, or fragment");
  }
  if (parsed.port === "")
    throw new TypeError("registry URL must contain the selected loopback port");
  parsed.pathname = "/";
  return parsed.href;
}

export function verdaccioConfiguration({ storage, host = "127.0.0.1", port }) {
  if (!isAbsolute(storage)) throw new TypeError("Verdaccio storage must be an absolute path");
  if (host !== "127.0.0.1" || !Number.isInteger(port) || port < 1 || port > 65_535) {
    throw new TypeError("Verdaccio must listen on one numeric IPv4 loopback port");
  }
  return [
    `storage: ${JSON.stringify(storage)}`,
    "max_body_size: 64mb",
    "auth:",
    "  htpasswd:",
    `    file: ${JSON.stringify(join(dirname(storage), "htpasswd"))}`,
    "    max_users: -1",
    "uplinks:",
    "  npmjs:",
    "    url: https://registry.npmjs.org/",
    "packages:",
    "  karst:",
    "    access: $all",
    "    publish: $all",
    "    unpublish: $all",
    "  karst-script-policy-fixture:",
    "    access: $all",
    "    publish: $all",
    "    unpublish: $all",
    "  '@*/*':",
    "    access: $all",
    "    publish: $authenticated",
    "    proxy: npmjs",
    "  '**':",
    "    access: $all",
    "    publish: $authenticated",
    "    proxy: npmjs",
    "log:",
    "  type: stdout",
    "  format: pretty",
    "  level: warn",
    "",
  ].join("\n");
}

function runFile(command, args, options = {}) {
  return new Promise((resolveRun) => {
    execFile(
      command,
      args,
      {
        encoding: "utf8",
        maxBuffer: 64 * 1024 * 1024,
        ...options,
      },
      (error, stdout, stderr) =>
        resolveRun(
          frozen({
            code: error === null ? 0 : typeof error.code === "number" ? error.code : 1,
            stdout,
            stderr,
            error,
          }),
        ),
    );
  });
}

function commandFailure(command, args, result) {
  const detail = (
    result.stderr ||
    result.stdout ||
    result.error?.message ||
    "unknown failure"
  ).trim();
  return new Error(`${command} ${args.join(" ")} failed (${result.code}): ${detail}`);
}

function repositoryNpmTools() {
  const manifestPath = NPM_MANIFEST_PATH;
  let manifest;
  try {
    manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  } catch (error) {
    throw new TypeError(`repository npm manifest is invalid: ${asError(error).message}`);
  }
  if (manifest.version.split(".")[0] !== SUPPORTED_NPM_MAJOR) {
    throw new TypeError(`repository npm must be 12.x; found ${manifest.version}`);
  }
  const bins =
    typeof manifest.bin === "string" ? { npm: manifest.bin, npx: manifest.bin } : manifest.bin;
  if (typeof bins?.npm !== "string" || typeof bins?.npx !== "string") {
    throw new TypeError(`repository npm ${SUPPORTED_NPM} has no npm and npx bin entries`);
  }
  const packageRoot = dirname(manifestPath);
  const tools = { npm: resolve(packageRoot, bins.npm), npx: resolve(packageRoot, bins.npx) };
  for (const [name, path] of Object.entries(tools)) {
    if (path !== packageRoot && !path.startsWith(`${packageRoot}${sep}`)) {
      throw new TypeError(`repository npm ${name} bin escapes its package root`);
    }
  }
  // Child creates discover the exact repository-generated wrappers first;
  // direct npm/npx calls below use the package's declared bin entries.
  const binDirectory = join(DEFAULT_REPOSITORY_ROOT, "node_modules", ".bin");
  return frozen({ ...tools, binDirectory, packageRoot, version: manifest.version });
}

function repositoryPnpmTools() {
  // pnpm 12 has no package export for Node resolution; its installed package manifest remains
  // the repository dependency boundary for the selected proof sample.
  const manifestPath = PNPM_MANIFEST_PATH;
  let manifest;
  try {
    manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  } catch (error) {
    throw new TypeError(`repository pnpm manifest is invalid: ${asError(error).message}`);
  }
  if (manifest.version.split(".")[0] !== SUPPORTED_PNPM_MAJOR) {
    throw new TypeError(`repository pnpm must be 12.x; found ${manifest.version}`);
  }
  const bin = typeof manifest.bin === "string" ? manifest.bin : manifest.bin?.pnpm;
  if (typeof bin !== "string") {
    throw new TypeError(`repository pnpm ${SUPPORTED_PNPM} has no pnpm bin entry`);
  }
  const packageRoot = dirname(manifestPath);
  const pnpm = resolve(packageRoot, bin);
  if (pnpm === packageRoot || !pnpm.startsWith(`${packageRoot}${sep}`)) {
    throw new TypeError("repository pnpm bin escapes its package root");
  }
  return frozen({
    pnpm,
    packageBinDirectory: dirname(pnpm),
    binDirectory: join(DEFAULT_REPOSITORY_ROOT, "node_modules", ".bin"),
    packageRoot,
    version: manifest.version,
  });
}

function withRepositoryToolPath(environment = process.env) {
  const npmTools = repositoryNpmTools();
  const pnpmTools = repositoryPnpmTools();
  const existingPath = typeof environment.PATH === "string" ? environment.PATH : "";
  const toolDirectories = [
    ...new Set([npmTools.binDirectory, pnpmTools.binDirectory, pnpmTools.packageBinDirectory]),
  ];
  return { ...environment, PATH: `${toolDirectories.join(delimiter)}${delimiter}${existingPath}` };
}

function repositoryToolEnvironment(options = {}) {
  return withRepositoryToolPath(options.env === undefined ? process.env : options.env);
}

async function runRepositoryNpm(args, options = {}) {
  const tools = repositoryNpmTools();
  return runFile(process.execPath, [tools.npm, ...args], {
    ...options,
    env: repositoryToolEnvironment(options),
  });
}

async function requireRepositoryNpm(args, options = {}) {
  const result = await runRepositoryNpm(args, options);
  if (result.code !== 0) throw commandFailure("npm", args, result);
  return result;
}

async function runRepositoryNpx(args, options = {}) {
  const tools = repositoryNpmTools();
  return runFile(process.execPath, [tools.npx, ...args], {
    ...options,
    env: repositoryToolEnvironment(options),
  });
}

async function runRepositoryPnpm(args, options = {}) {
  const tools = repositoryPnpmTools();
  return runFile(tools.pnpm, args, {
    ...options,
    env: repositoryToolEnvironment(options),
  });
}

async function runProjectManager(manager, args, options = {}) {
  return managerName(manager) === "npm"
    ? runRepositoryNpm(args, options)
    : runRepositoryPnpm(args, options);
}

async function runBootstrapCommand(command, options = {}) {
  // The command's own variables replace both spellings the lane environment sets.
  const env = { ...(options.env ?? process.env) };
  for (const [key, value] of Object.entries(command.environment)) {
    delete env[key.toUpperCase()];
    env[key] = value;
  }
  const selected = { ...options, env };
  return command.manager === "npm"
    ? runRepositoryNpx(command.args, selected)
    : runRepositoryPnpm(command.args, selected);
}

async function requireBootstrapCommand(command, options = {}) {
  const result = await runBootstrapCommand(command, options);
  if (result.code !== 0) throw commandFailure(command.command, command.args, result);
  return result;
}

async function requireSuccess(command, args, options) {
  const result = await runFile(command, args, options);
  if (result.code !== 0) throw commandFailure(command, args, result);
  return result;
}

async function git(repositoryRoot, args) {
  return (await requireSuccess("git", args, { cwd: repositoryRoot })).stdout.trim();
}

export async function assertCleanReleaseOrigin({ repositoryRoot, staging }) {
  const repository = await realpath(repositoryRoot);
  const stage = await realpath(staging);
  if (stage === repository || stage.startsWith(`${repository}${sep}`)) {
    throw new TypeError("release staging must be outside the selected Karst checkout");
  }
  const statusText = await git(repository, ["status", "--porcelain=v1", "--untracked-files=all"]);
  if (statusText !== "")
    throw new TypeError("standalone publication requires a clean committed tree");
  const head = await git(repository, ["rev-parse", "HEAD"]);
  if (!FULL_COMMIT.test(head))
    throw new TypeError("release HEAD must be one full lowercase git commit");
  const manifest = JSON.parse(await readFile(join(stage, "package.json"), "utf8"));
  const metadata = JSON.parse(await readFile(join(stage, RELEASE_METADATA_PATH), "utf8"));
  const commit = releaseCommit(manifest.version);
  if (manifest.name !== "karst" || metadata.schema !== "karst.standalone-release.v1") {
    throw new TypeError("staging is not a Karst standalone release");
  }
  if (commit !== head || metadata.commit !== head || metadata.version !== manifest.version) {
    throw new TypeError("staging release identity differs from the clean selected HEAD");
  }
  for (const origin of metadata.origins ?? []) {
    if (origin.commit !== head)
      throw new TypeError(`private origin ${origin.package} differs from selected HEAD`);
  }
  return frozen({ repository, staging: stage, head, manifest, metadata });
}

async function regularInventory(root, excluded = new Set()) {
  const rows = [];
  const walk = async (directory) => {
    for (const entry of (await readdir(directory, { withFileTypes: true })).sort((a, b) =>
      compare(a.name, b.name),
    )) {
      const path = join(directory, entry.name);
      const name = normalize(relative(root, path));
      if (excluded.has(name)) continue;
      if (entry.isDirectory()) await walk(path);
      else if (entry.isFile())
        rows.push(frozen({ path: name, digest: sha256(await readFile(path)) }));
      else throw new TypeError(`proof input contains a non-file entry: ${name}`);
    }
  };
  await walk(root);
  // Bytewise by full path, as rosters are sorted: a directory walk visits `spelling/a.txt` before
  // its sibling `spelling-dictionary.js`, which sorts first as a path.
  return rows.sort((left, right) => compare(left.path, right.path));
}

function concreteReleaseTargets(manifest, metadata) {
  const targets = [
    ...Object.values(manifest.bin ?? {}),
    ...Object.values(manifest.exports ?? {}).flatMap((entry) =>
      typeof entry === "string" ? [entry] : Object.values(entry),
    ),
    ...metadata.entries.map((entry) => entry.output),
    ...metadata.projectExports.flatMap((entry) => [entry.output, entry.declarations]),
    ...metadata.runtimeAssets.map((entry) => entry.path),
    metadata.notices.output,
  ].map((target) => target.replace(/^\.\//u, ""));
  for (const target of targets) {
    if (target === "" || /[*?{}[\]]/u.test(target)) {
      throw new TypeError(`release target must be concrete: ${target}`);
    }
  }
  return sortedUnique(targets);
}

const RELEASE_METADATA_PATH = "release-metadata.json";

/**
 * The release's per-file roster: release metadata's `files` (every file but the metadata itself,
 * with its digest) plus `release-metadata.json`, sorted by path.
 */
function releaseFileRoster(metadata) {
  if (
    !Array.isArray(metadata.files) ||
    metadata.files.some(
      (row) => typeof row?.path !== "string" || typeof row.digest !== "string" || row.path === "",
    )
  ) {
    throw new TypeError("release metadata files must be one roster of paths and digests");
  }
  const digests = new Map(metadata.files.map((row) => [row.path, row.digest]));
  if (digests.size !== metadata.files.length || digests.has(RELEASE_METADATA_PATH))
    throw new TypeError("release metadata files contain duplicates");
  return frozen({ paths: sortedUnique([...digests.keys(), RELEASE_METADATA_PATH]), digests });
}

/**
 * Staging holds exactly release metadata's per-file roster, each file with its recorded digest;
 * the manifest's `files` entries (files or directories, as npm reads them) cover every file and
 * name nothing absent.
 */
export async function assertStagingInventory({ staging, manifest, metadata }) {
  if (!Array.isArray(manifest.files) || manifest.files.some((file) => typeof file !== "string")) {
    throw new TypeError("release manifest files must be one concrete string roster");
  }
  const entries = sortedUnique(manifest.files.map((path) => path.replace(/^\.\//u, "")));
  if (entries.length !== manifest.files.length)
    throw new TypeError("release manifest files contain duplicates");
  const roster = releaseFileRoster(metadata);
  const inventory = await regularInventory(staging);
  const actual = inventory.map((row) => row.path);
  if (JSON.stringify(actual) !== JSON.stringify(roster.paths)) {
    throw new TypeError(
      `staging inventory differs from release metadata files: expected ${roster.paths.length}; found ${actual.length}`,
    );
  }
  for (const row of inventory) {
    const recorded = roster.digests.get(row.path);
    if (recorded !== undefined && recorded !== row.digest)
      throw new TypeError(`staging file digest differs from release metadata: ${row.path}`);
  }
  const covers = (entry, path) => path === entry || path.startsWith(`${entry}/`);
  for (const path of actual) {
    if (path !== "package.json" && !entries.some((entry) => covers(entry, path)))
      throw new TypeError(`staging file is absent from manifest files: ${path}`);
  }
  for (const entry of entries) {
    if (!actual.some((path) => covers(entry, path)))
      throw new TypeError(`manifest files entry names no staged file: ${entry}`);
  }
  const rosterSet = new Set(roster.paths);
  const targets = concreteReleaseTargets(manifest, metadata);
  for (const target of targets) {
    if (!rosterSet.has(target))
      throw new TypeError(`advertised release target is absent from packed files: ${target}`);
  }
  return frozen({ files: roster.paths, targets });
}

function parsePackResult(stdout) {
  let parsed;
  try {
    parsed = JSON.parse(stdout);
  } catch (error) {
    throw new TypeError(`npm pack did not return JSON: ${asError(error).message}`);
  }
  const results = Array.isArray(parsed)
    ? parsed
    : parsed !== null && typeof parsed === "object"
      ? Object.values(parsed)
      : [];
  if (results.length !== 1 || typeof results[0]?.filename !== "string") {
    throw new TypeError("npm pack must return exactly one archive result");
  }
  return results[0];
}

function assertPackInventory(packResult, expectedFiles, manifest) {
  const files = packResult.files?.map((row) => row.path).sort(compare);
  if (!Array.isArray(files) || JSON.stringify(files) !== JSON.stringify(expectedFiles)) {
    throw new TypeError("exact archive inventory differs from the verified staging inventory");
  }
  for (const target of Object.values(manifest.bin ?? {}).map((path) =>
    path.replace(/^\.\//u, ""),
  )) {
    const bin = packResult.files.find((row) => row.path === target);
    if (bin === undefined || (bin.mode & 0o111) === 0)
      throw new TypeError(`packed bin is not executable: ${target}`);
  }
}

export async function packStagingOnce({ staging, archiveDirectory, manifest, metadata }) {
  await mkdir(archiveDirectory, { recursive: false });
  const inventory = await assertStagingInventory({ staging, manifest, metadata });
  const result = await requireRepositoryNpm([
    "pack",
    "--json",
    "--ignore-scripts",
    "--pack-destination",
    archiveDirectory,
    staging,
  ]);
  const packed = parsePackResult(result.stdout);
  assertPackInventory(packed, inventory.files, manifest);
  const archive = resolve(archiveDirectory, packed.filename);
  const bytes = await readFile(archive);
  const integrity = sha512(bytes);
  const shasum = createHash("sha1").update(bytes).digest("hex");
  if (!SHA512_INTEGRITY.test(integrity)) throw new TypeError("packed archive integrity is invalid");
  if (packed.integrity !== integrity || packed.shasum !== shasum) {
    throw new TypeError("npm pack identity differs from the exact archive bytes");
  }
  return frozen({ archive, filename: packed.filename, integrity, shasum, files: inventory.files });
}

function dependencyVersions(manifest) {
  return new Map(
    Object.entries({
      ...manifest.dependencies,
      ...manifest.optionalDependencies,
      ...manifest.peerDependencies,
    }),
  );
}

export function assertReleaseDependencies({ manifest, metadata }) {
  const declared = dependencyVersions(manifest);
  for (const [name, version] of declared) {
    if (!EXACT_PACKAGE_VERSION.test(version))
      throw new TypeError(`release dependency is not exact: ${name}@${version}`);
  }
  const expected = new Map(metadata.externals.dependencies.map((row) => [row.name, row.version]));
  if (expected.size !== declared.size)
    throw new TypeError("release dependency roster differs from release metadata");
  for (const [name, version] of expected) {
    if (declared.get(name) !== version)
      throw new TypeError(`release dependency identity differs for ${name}`);
  }
  const selectedNative = new Map(
    metadata.externals.nativeInputs.map((row) => [row.name, row.version]),
  );
  for (const probe of NATIVE_PROBES) {
    if (selectedNative.get(probe.wrapper) !== declared.get(probe.wrapper)) {
      throw new TypeError(`release native probe roster is incomplete for ${probe.wrapper}`);
    }
  }
  return frozen({ declared, selectedNative });
}

function installedRelativePath(packageRoot, path, label) {
  if (typeof path !== "string" || path === "" || isAbsolute(path) || path.includes("\\")) {
    throw new TypeError(`${label} is not a package-relative path`);
  }
  const parts = path.replace(/^\.\//u, "").split("/");
  if (parts.some((part) => part === "" || part === "." || part === "..")) {
    throw new TypeError(`${label} escapes the installed package`);
  }
  return join(packageRoot, ...parts);
}

/** Verify the concrete release layout through the installed package boundary. */
export async function assertInstalledProductLayout({ packageRoot, manifest, metadata }) {
  const root = await realpath(packageRoot);
  const advertised = new Set(releaseFileRoster(metadata).paths);
  const readInstalledFile = async (path, label) => {
    const relativePath = path.replace(/^\.\//u, "");
    if (!advertised.has(relativePath))
      throw new TypeError(`${label} is absent from the release file roster`);
    const selected = installedRelativePath(root, relativePath, label);
    const resolved = await realpath(selected);
    if (resolved !== root && !resolved.startsWith(`${root}${sep}`)) {
      throw new TypeError(`${label} resolves outside the installed package`);
    }
    if (!(await stat(resolved)).isFile()) throw new TypeError(`${label} is not a regular file`);
    return readFile(resolved);
  };

  const entries = [];
  for (const entry of metadata.entries ?? []) {
    await readInstalledFile(entry.output, `installed entry ${entry.id}`);
    entries.push(entry.output.replace(/^\.\//u, ""));
  }

  const exports = [];
  const declarations = [];
  for (const projectExport of metadata.projectExports ?? []) {
    const subpath = `.${projectExport.specifier.slice("karst".length)}`;
    const declared = manifest.exports?.[subpath];
    if (
      declared?.import?.replace(/^\.\//u, "") !== projectExport.output.replace(/^\.\//u, "") ||
      declared?.types?.replace(/^\.\//u, "") !== projectExport.declarations.replace(/^\.\//u, "")
    ) {
      throw new TypeError(
        `installed export ${projectExport.specifier} differs from release metadata`,
      );
    }
    await readInstalledFile(projectExport.output, `installed export ${projectExport.specifier}`);
    await readInstalledFile(
      projectExport.declarations,
      `installed declaration ${projectExport.specifier}`,
    );
    exports.push(projectExport.specifier);
    declarations.push(projectExport.declarations.replace(/^\.\//u, ""));
  }

  const runtimeAssets = [];
  for (const asset of metadata.runtimeAssets ?? []) {
    const bytes = await readInstalledFile(asset.path, `installed runtime asset ${asset.path}`);
    if (sha256(bytes) !== asset.digest) {
      throw new TypeError(`installed runtime asset digest differs: ${asset.path}`);
    }
    runtimeAssets.push(asset.path.replace(/^\.\//u, ""));
  }

  return frozen({
    entries: frozen(entries.sort(compare)),
    exports: frozen(exports.sort(compare)),
    declarations: frozen(declarations.sort(compare)),
    runtimeAssets: frozen(runtimeAssets.sort(compare)),
  });
}

function lifecycleName(value) {
  if (typeof value !== "string") throw new TypeError("lifecycle policy entries must be strings");
  if (!PACKAGE_NAME.test(value))
    throw new TypeError(`lifecycle policy entry is not a package name: ${value}`);
  return value;
}

/**
 * Package names of the release's installed closure, which the release metadata records
 * (`externals.installedPackages`). A release without them has no closure evidence, so only its
 * selected dependencies count.
 */
export async function installedPackageNames(release) {
  const names = release.metadata?.externals?.installedPackages;
  if (names === undefined) return frozen([]);
  if (
    !Array.isArray(names) ||
    !names.every((name) => typeof name === "string" && PACKAGE_NAME.test(name)) ||
    JSON.stringify(names) !== JSON.stringify([...new Set(names)].sort(compare))
  ) {
    throw new TypeError(
      "release metadata installed package names are not sorted unique package names",
    );
  }
  return frozen([...names]);
}

/**
 * Derive both one-off manager arguments from the same reviewed package-name
 * policy. Exact versions remain independently verified release dependencies.
 * A policy name must be a selected release dependency or a package of the
 * release's installed closure (`installedPackages`), the rule release assembly
 * applies to the census.
 */
export function lifecyclePolicy(metadata, phase, installedPackages = []) {
  if (phase !== "bootstrap" && phase !== "generatedProject") {
    throw new TypeError(`unknown lifecycle policy phase: ${phase}`);
  }
  const rows = metadata?.lifecycleScripts?.[phase];
  if (!Array.isArray(rows) || !rows.every((row) => typeof row === "string")) {
    throw new TypeError(`release metadata has no ${phase} lifecycle policy`);
  }
  const packages = rows.map(lifecycleName);
  const sorted = [...new Set(packages)].sort(compare);
  if (JSON.stringify(packages) !== JSON.stringify(sorted)) {
    throw new TypeError("lifecycle policy is not sorted and unique");
  }
  const dependencyNames = new Set([
    ...(metadata.externals?.dependencies ?? []).map((row) => row.name),
    ...installedPackages,
  ]);
  for (const name of packages) {
    if (!dependencyNames.has(name))
      throw new TypeError(`lifecycle policy names unselected package ${name}`);
  }
  const npm = `--allow-scripts=${packages.join(",")}`;
  const pnpm = packages.map((name) => `--allow-build=${name}`);
  return frozen({
    phase,
    packages: frozen(packages),
    npm,
    pnpm: frozen(pnpm),
  });
}

export const deriveLifecyclePolicy = lifecyclePolicy;

function extendLifecyclePolicy(policy, additionalNames, phase) {
  const packages = [...policy.packages, ...additionalNames].map(lifecycleName);
  if (new Set(packages).size !== packages.length)
    throw new TypeError("lifecycle policy repeats a package name");
  return frozen({
    phase,
    packages: frozen(packages),
    npm: `--allow-scripts=${packages.join(",")}`,
    pnpm: frozen(packages.map((name) => `--allow-build=${name}`)),
  });
}

function managerName(manager) {
  if (manager !== "npm" && manager !== "pnpm")
    throw new TypeError(`unsupported project manager: ${manager}`);
  return manager;
}

/**
 * `npx` and `pnpm dlx` can approve an install script but cannot deny one, and
 * under their strict setting they refuse an undecided script. The release
 * installs a package whose script it denies, so the one-off acquisition runs
 * with that setting off: an unapproved script is skipped, not run (HUMAN
 * 2026-10-12). Only the environment variable selects this in pnpm 12, and it
 * overrides a user `.npmrc` in npm; `karst create` drops both before the
 * project install.
 */
const BOOTSTRAP_ENVIRONMENT = frozen({
  npm: frozen({ npm_config_strict_allow_scripts: "false" }),
  pnpm: frozen({ pnpm_config_strict_dep_builds: "false" }),
});

export function bootstrapCommand({ manager, version, projectDirectory, policy }) {
  const selectedManager = managerName(manager);
  const acquisition = karstAcquisitionSpecifier(version);
  if (
    typeof projectDirectory !== "string" ||
    projectDirectory === "" ||
    isAbsolute(projectDirectory)
  ) {
    throw new TypeError("bootstrap project directory must be one relative path");
  }
  if (policy === undefined || !Array.isArray(policy.pnpm) || typeof policy.npm !== "string") {
    throw new TypeError("bootstrap command requires the derived lifecycle policy");
  }
  const args =
    selectedManager === "npm"
      ? [policy.npm, acquisition, "create", projectDirectory, "--use-npm"]
      : [...policy.pnpm, "dlx", acquisition, "create", projectDirectory, "--use-pnpm"];
  return frozen({
    manager: selectedManager,
    command: selectedManager === "npm" ? "npx" : "pnpm",
    args: frozen(args),
    environment: BOOTSTRAP_ENVIRONMENT[selectedManager],
    acquisition,
  });
}

export function frozenInstallCommand(manager) {
  const selectedManager = managerName(manager);
  return frozen({
    command: selectedManager,
    args: frozen(selectedManager === "npm" ? ["ci"] : ["install", "--frozen-lockfile"]),
  });
}

/**
 * The release's resolution cutoff for one manager child (`release-resolution.ts`), read from the
 * staged release metadata, as every npm install Karst runs for the release takes it; pnpm gets
 * none. `exempt` names the packages this proof publishes to the registry after the build: npm,
 * which cannot exclude a package, moves its cutoff to the latest one's publish time there.
 */
export function releaseCutoffEnvironment({ manager, metadata, registryUrl, exempt = [] }) {
  return releaseResolutionEnvironment(
    manager,
    resolutionCutoffOf(metadata.resolutionCutoff),
    exempt,
    {
      publishTime: async ({ name, version }) => {
        const time = (await npmJson("view", registryUrl, [`${name}@${version}`, "time"]))?.[
          version
        ];
        if (typeof time !== "string")
          throw new TypeError(`registry has no publish time for ${name}@${version}`);
        return time;
      },
    },
  );
}

/** `env` with `resolution`'s entries, replacing each one's other spelling. */
function withResolution(env, resolution) {
  const result = { ...env };
  for (const [key, value] of Object.entries(resolution)) {
    delete result[key.toLowerCase()];
    delete result[key.toUpperCase()];
    result[key] = value;
  }
  return result;
}

function isolatedNpmEnvironment(npmrc) {
  const env = { ...process.env };
  delete env.NODE_PATH;
  delete env.npm_config_prefix;
  delete env.NPM_CONFIG_PREFIX;
  env.NPM_CONFIG_USERCONFIG = npmrc;
  env.npm_config_userconfig = npmrc;
  env.npm_config_audit = "false";
  env.npm_config_fund = "false";
  env.npm_config_update_notifier = "false";
  // Keep every tarball the proof packs, publishes or fetches out of the user's npm cache: each
  // run has a new version and a new registry port, so nothing cached there is ever read again.
  env.npm_config_cache = join(dirname(npmrc), "npm-cache");
  env.NPM_CONFIG_CACHE = env.npm_config_cache;
  return env;
}

function isolatedManagerEnvironment({
  manager,
  npmrc,
  cacheDirectory,
  registryUrl,
  resolution = {},
}) {
  const env = withResolution(isolatedNpmEnvironment(npmrc), resolution);
  for (const key of [
    "npm_config_global",
    "NPM_CONFIG_GLOBAL",
    "npm_config_workspace",
    "NPM_CONFIG_WORKSPACE",
    "npm_config_workspaces",
    "NPM_CONFIG_WORKSPACES",
    "pnpm_config_workspace_dir",
    "PNPM_CONFIG_WORKSPACE_DIR",
    "PNPM_HOME",
  ])
    delete env[key];
  env.npm_config_registry = registryUrl;
  env.NPM_CONFIG_REGISTRY = registryUrl;
  env.npm_config_cache = join(cacheDirectory, "npm-cache");
  env.NPM_CONFIG_CACHE = env.npm_config_cache;
  env.pnpm_config_store_dir = join(cacheDirectory, "pnpm-store");
  env.PNPM_CONFIG_STORE_DIR = env.pnpm_config_store_dir;
  // `pnpm dlx` installs into the cache directory, not the store.
  env.pnpm_config_cache_dir = join(cacheDirectory, "pnpm-cache");
  env.PNPM_CONFIG_CACHE_DIR = env.pnpm_config_cache_dir;
  env.pnpm_config_strict_dep_builds = "true";
  env.PNPM_CONFIG_STRICT_DEP_BUILDS = "true";
  env.npm_config_user_agent =
    manager === "npm"
      ? `npm/${SUPPORTED_NPM} node/${process.versions.node}`
      : `pnpm/${SUPPORTED_PNPM} npm/? node/${process.versions.node}`;
  return withRepositoryToolPath(env);
}

function installedProjectEnvironment(projectPath, repositoryRoot, executableGuard, measurement) {
  const forbiddenRoots = [resolve(repositoryRoot), resolve(DEFAULT_REPOSITORY_ROOT)];
  const path = (process.env.PATH ?? "").split(delimiter).filter((entry) => {
    if (!isAbsolute(entry)) return false;
    const candidate = resolve(entry);
    return !forbiddenRoots.some(
      (root) => candidate === root || candidate.startsWith(`${root}${sep}`),
    );
  });
  const environment = {
    ...process.env,
    PATH: [
      ...(executableGuard === undefined ? [] : [executableGuard.binDirectory]),
      join(projectPath, "node_modules", ".bin"),
      ...path,
    ].join(delimiter),
  };
  for (const name of Object.keys(environment)) {
    if (/^WATCHMAN(?:_|$)/iu.test(name)) delete environment[name];
  }
  if (executableGuard !== undefined) {
    environment.KARST_T9D_WATCHMAN_GUARD_MARKER = executableGuard.markerPath;
  }
  delete environment.NODE_PATH;
  delete environment.NODE_OPTIONS;
  // The test lanes select `direct`; an installed service runs the release's default boundary mode.
  delete environment.KARST_BOUNDARY_MODE;
  if (measurement !== undefined) {
    const projectRoot = resolve(projectPath);
    const preloadPath = resolve(measurement.preloadPath);
    const eventPath = resolve(measurement.eventPath);
    const costPath = resolve(measurement.costPath);
    for (const path of [preloadPath, eventPath, costPath]) {
      if (path !== projectRoot && !path.startsWith(`${projectRoot}${sep}`)) {
        throw new TypeError("installed measurement paths must be project-local");
      }
    }
    environment.NODE_OPTIONS = `--import=${pathToFileURL(preloadPath).href}`;
    environment.KARST_INSTALLED_MEASUREMENT_EVENTS = eventPath;
    environment.KARST_INSTALLED_MEASUREMENT_COSTS = costPath;
  }
  return environment;
}

function checkoutDeniedInvocation(repositoryRoot, command, args, reportChild = false) {
  const roots = [...new Set([resolve(repositoryRoot), resolve(DEFAULT_REPOSITORY_ROOT)])];
  const hiddenRoots = roots.filter(
    (root) =>
      !roots.some((candidate) => candidate !== root && root.startsWith(`${candidate}${sep}`)),
  );
  return frozen({
    command: BUBBLEWRAP,
    args: frozen([
      "--die-with-parent",
      ...(reportChild ? ["--info-fd", "3"] : []),
      "--bind",
      "/",
      "/",
      "--dev-bind",
      "/dev",
      "/dev",
      "--proc",
      "/proc",
      ...hiddenRoots.flatMap((root) => ["--tmpfs", root]),
      "--",
      command,
      ...args,
    ]),
  });
}

async function bubblewrapChildProcessId(stream) {
  if (stream === null) throw new TypeError("Bubblewrap child information pipe is missing");
  let source = "";
  for await (const chunk of stream) source += chunk;
  let parsed;
  try {
    parsed = JSON.parse(source);
  } catch {
    throw new TypeError("Bubblewrap child information is invalid");
  }
  if (!Number.isSafeInteger(parsed?.["child-pid"]) || parsed["child-pid"] <= 0) {
    throw new TypeError("Bubblewrap child information has no process id");
  }
  return parsed["child-pid"];
}

async function writeNpmrc(path, registryUrl, publishToken) {
  const registry = new URL(assertLoopbackRegistry(registryUrl));
  const lines = [`registry=${registry.href}`, "audit=false", "fund=false", "update-notifier=false"];
  if (publishToken !== undefined)
    lines.splice(1, 0, `//${registry.host}/:_authToken=${publishToken}`);
  await writeFile(path, `${lines.join("\n")}\n`, { mode: 0o600 });
  await chmod(path, 0o600);
}

async function writeBootstrapNpmrc(path, registryUrl) {
  await writeNpmrc(path, registryUrl);
  await writeFile(path, `${await readFile(path, "utf8")}strict-allow-scripts=true\n`, {
    encoding: "utf8",
    mode: 0o600,
  });
  await chmod(path, 0o600);
}

async function installedManifest(root, name) {
  const packageRoot = join(root, "node_modules", ...name.split("/"));
  const manifest = JSON.parse(await readFile(join(packageRoot, "package.json"), "utf8"));
  return frozen({ packageRoot, manifest });
}

async function resolvedInstalledManifest(anchor, name) {
  const resolver = createRequire(join(anchor, "package.json"));
  let manifestPath;
  try {
    manifestPath = resolver.resolve(`${name}/package.json`);
  } catch {
    const entry = resolver.resolve(name);
    let directory = dirname(entry);
    while (directory !== dirname(directory)) {
      const candidate = join(directory, "package.json");
      try {
        const manifest = JSON.parse(await readFile(candidate, "utf8"));
        if (manifest.name === name) return frozen({ packageRoot: directory, manifest });
      } catch {
        // Continue toward the package root.
      }
      directory = dirname(directory);
    }
    throw new TypeError(`installed native package has no manifest: ${name}`);
  }
  return frozen({
    packageRoot: dirname(manifestPath),
    manifest: JSON.parse(await readFile(manifestPath, "utf8")),
  });
}

async function resolvedInstalledSolidEntry(anchor, name, projectPath) {
  const selected = await resolvedInstalledManifest(anchor, name);
  const solidTarget = selected.manifest.exports?.["."]?.solid;
  if (typeof solidTarget !== "string" || !solidTarget.startsWith("./")) {
    throw new TypeError(`installed package has no exact Solid root export: ${name}`);
  }
  const packageRoot = await realpath(selected.packageRoot);
  const entry = await realpath(join(packageRoot, solidTarget));
  const projectRoot = await realpath(projectPath);
  if (!entry.startsWith(`${packageRoot}${sep}`) || !entry.startsWith(`${projectRoot}${sep}`)) {
    throw new TypeError(`installed Solid package entry escapes the generated project: ${name}`);
  }
  return entry;
}

function lockHasPackage(lock, manager, name, version) {
  if (manager === "npm") {
    return Object.entries(lock.packages ?? {}).some(
      ([path, value]) =>
        (path === `node_modules/${name}` || path.endsWith(`/node_modules/${name}`)) &&
        value?.version === version,
    );
  }
  return Object.keys(lock.packages ?? {}).some(
    (key) => key === `${name}@${version}` || key.startsWith(`${name}@${version}(`),
  );
}

async function proveInstalledNativeAuthority({ project, release }) {
  const expected = [];
  const installed = [];
  const packageByName = new Map();
  const projectRoot = await realpath(project.projectPath);
  const select = async (anchor, name, version) => {
    if (typeof version !== "string" || !EXACT_PACKAGE_VERSION.test(version)) {
      throw new TypeError(`release has no exact native dependency identity for ${name}`);
    }
    const selected = await resolvedInstalledManifest(anchor, name);
    const root = await realpath(selected.packageRoot);
    if (root !== projectRoot && !root.startsWith(`${projectRoot}${sep}`)) {
      throw new TypeError(`installed native package escapes the generated project: ${name}`);
    }
    expected.push(frozen({ name, version }));
    installed.push(frozen({ name: selected.manifest.name, version: selected.manifest.version }));
    packageByName.set(name, frozen({ root, manifest: selected.manifest }));
  };
  for (const probe of NATIVE_PROBES) {
    await select(
      project.karstPackageRoot,
      probe.wrapper,
      dependencyVersions(release.manifest).get(probe.wrapper),
    );
    // A binding package is its wrapper's optional dependency, at the version the wrapper pins.
    const wrapper = packageByName.get(probe.wrapper);
    if (probe.platformPackage !== probe.wrapper) {
      await select(
        wrapper.root,
        probe.platformPackage,
        wrapper.manifest.optionalDependencies?.[probe.platformPackage],
      );
    }
  }
  const lockText = await readFile(project.lockPath, "utf8");
  const lock = project.manager === "npm" ? JSON.parse(lockText) : parseYaml(lockText);
  const locked = expected.filter((row) =>
    lockHasPackage(lock, project.manager, row.name, row.version),
  );
  assertExactNativeAuthority({ expected, installed, locked });
  const bindings = [];
  for (const probe of NATIVE_PROBES) {
    const wrapper = packageByName.get(probe.wrapper);
    const platform = packageByName.get(probe.platformPackage);
    const binary = join(platform.root, probe.binary);
    const binaryStat = await stat(binary);
    if (!binaryStat.isFile() || (probe.binaryVersion && (binaryStat.mode & 0o111) === 0)) {
      throw new TypeError(
        `project native binding is invalid: ${probe.platformPackage}/${probe.binary}`,
      );
    }
    bindings.push(
      frozen({
        wrapper: frozen({ name: probe.wrapper, version: wrapper.manifest.version }),
        platform: frozen({ name: probe.platformPackage, version: platform.manifest.version }),
        binaryDigest: sha256(await readFile(binary)),
      }),
    );
  }
  return frozen({
    installedAuthorityIdentity: project.installedAuthorityIdentity,
    lockDigest: project.lockDigest,
    identities: frozen(bindings),
  });
}

export async function probeNativeArchive({ archive, proofRoot, manifest, metadata, registryUrl }) {
  assertReleaseDependencies({ manifest, metadata });
  if (
    process.platform !== "linux" ||
    process.arch !== "x64" ||
    process.report.getReport().header.glibcVersionRuntime === undefined
  ) {
    throw new TypeError("native release probes support only Linux x64 glibc");
  }
  const probeRoot = join(proofRoot, "native-probe");
  await mkdir(probeRoot, { recursive: false });
  await writeFile(
    join(probeRoot, "package.json"),
    '{"name":"karst-native-probe","private":true}\n',
  );
  const npmrc = join(probeRoot, ".npmrc");
  await writeNpmrc(npmrc, registryUrl);
  await requireRepositoryNpm(
    ["install", "--ignore-scripts", "--no-package-lock", "--no-save", archive],
    {
      cwd: probeRoot,
      env: withResolution(
        isolatedNpmEnvironment(npmrc),
        await releaseCutoffEnvironment({ manager: "npm", metadata }),
      ),
    },
  );

  const versions = dependencyVersions(manifest);
  const platforms = new Map();
  for (const probe of NATIVE_PROBES) {
    const wrapper = await installedManifest(probeRoot, probe.wrapper);
    // The binding is found from its wrapper, as Node finds it, whatever layout the install chose.
    const platform =
      probe.platformPackage === probe.wrapper
        ? wrapper
        : await resolvedInstalledManifest(wrapper.packageRoot, probe.platformPackage);
    platforms.set(probe.platformPackage, platform);
    const platformVersion =
      probe.platformPackage === probe.wrapper
        ? versions.get(probe.wrapper)
        : wrapper.manifest.optionalDependencies?.[probe.platformPackage];
    if (
      wrapper.manifest.version !== versions.get(probe.wrapper) ||
      platform.manifest.version !== platformVersion
    ) {
      throw new TypeError(`installed native identity differs for ${probe.wrapper}`);
    }
    const binary = join(platform.packageRoot, probe.binary);
    const binaryStat = await stat(binary);
    if (!binaryStat.isFile())
      throw new TypeError(`native input is not a file: ${probe.platformPackage}/${probe.binary}`);
    if (probe.binaryVersion && (binaryStat.mode & 0o111) === 0) {
      throw new TypeError(
        `native executable is not executable: ${probe.platformPackage}/${probe.binary}`,
      );
    }
  }

  const loadScript = [
    "import { createRequire } from 'node:module';",
    "import { pathToFileURL } from 'node:url';",
    "import { dirname, join } from 'node:path';",
    "const require = createRequire(pathToFileURL(join(process.cwd(), 'probe.mjs')));",
    `const probes = ${JSON.stringify(NATIVE_PROBES)};`,
    "for (const probe of probes) {",
    "  const loaded = await import(pathToFileURL(require.resolve(probe.wrapper)).href);",
    "  const surface = probe.exportName === null ? loaded.default : loaded[probe.exportName] ?? loaded.default?.[probe.exportName];",
    "  if (typeof surface !== 'function') throw new Error(`native wrapper ${probe.wrapper} did not load ${probe.exportName}`);",
    "  if (probe.nativeAddon) {",
    "    const native = require(join(dirname(require.resolve(probe.platformPackage)), probe.binary));",
    "    const nativeSurface = probe.exportName === null ? native : native[probe.exportName];",
    "    if (typeof nativeSurface !== 'function') throw new Error(`native binary ${probe.platformPackage}/${probe.binary} did not load`);",
    "  }",
    "}",
  ].join("\n");
  await requireSuccess(process.execPath, ["--input-type=module", "--eval", loadScript], {
    cwd: probeRoot,
    env: { ...process.env, NODE_PATH: "" },
  });
  const esbuild = NATIVE_PROBES[0];
  const platform = platforms.get(esbuild.platformPackage);
  const binaryResult = await requireSuccess(
    join(platform.packageRoot, esbuild.binary),
    ["--version"],
    {
      cwd: probeRoot,
      env: { ...process.env, NODE_PATH: "" },
    },
  );
  if (binaryResult.stdout.trim() !== versions.get(esbuild.wrapper)) {
    throw new TypeError("esbuild binary version differs from the release dependency identity");
  }
  return frozen({
    probeRoot,
    nativePackages: [
      ...new Set(NATIVE_PROBES.flatMap((probe) => [probe.wrapper, probe.platformPackage])),
    ],
  });
}

async function unusedLoopbackPort() {
  const server = createServer();
  await new Promise((resolveListen, rejectListen) => {
    server.once("error", rejectListen);
    server.listen(0, "127.0.0.1", resolveListen);
  });
  const address = server.address();
  if (address === null || typeof address === "string")
    throw new TypeError("failed to select a loopback port");
  await new Promise((resolveClose, rejectClose) =>
    server.close((error) => (error === undefined ? resolveClose() : rejectClose(error))),
  );
  return address.port;
}

async function verdaccioExecutable() {
  const manifestPath = requireFromRepository.resolve("verdaccio/package.json");
  const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
  const relativeBin = typeof manifest.bin === "string" ? manifest.bin : manifest.bin?.verdaccio;
  if (typeof relativeBin !== "string") throw new TypeError("pinned Verdaccio has no CLI entry");
  return resolve(dirname(manifestPath), relativeBin);
}

async function waitUntilReady(url, processHandle, log) {
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    if (processHandle.exitCode !== null || processHandle.signalCode !== null) {
      throw new Error(`Verdaccio exited before readiness: ${log()}`);
    }
    try {
      const response = await fetch(new URL("-/ping", url));
      if (response.ok) return;
    } catch {
      // The loopback listener is not ready yet.
    }
    await new Promise((resolveWait) => setTimeout(resolveWait, 50));
  }
  throw new Error(`Verdaccio did not become ready: ${log()}`);
}

async function stopProcess(child) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exited = new Promise((resolveExit) => child.once("exit", resolveExit));
  child.kill("SIGTERM");
  let timeoutId;
  const timeout = new Promise((resolveTimeout) => {
    timeoutId = setTimeout(resolveTimeout, 5_000, "timeout");
  });
  const outcome = await Promise.race([exited, timeout]);
  clearTimeout(timeoutId);
  if (outcome === "timeout" && child.exitCode === null && child.signalCode === null) {
    child.kill("SIGKILL");
    await exited;
  }
}

async function stopIsolatedProcess(child, processId) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exited = new Promise((resolveExit) => child.once("exit", resolveExit));
  try {
    process.kill(processId, "SIGTERM");
  } catch (error) {
    if (error?.code !== "ESRCH") throw error;
  }
  let timeoutId;
  const timeout = new Promise((resolveTimeout) => {
    timeoutId = setTimeout(resolveTimeout, 5_000, "timeout");
  });
  const outcome = await Promise.race([exited, timeout]);
  clearTimeout(timeoutId);
  if (outcome === "timeout" && child.exitCode === null && child.signalCode === null) {
    child.kill("SIGKILL");
    await exited;
  }
}

export async function startLoopbackRegistry({ proofRoot }) {
  if (!isAbsolute(proofRoot)) throw new TypeError("proof root must be absolute");
  await mkdir(proofRoot, { recursive: false });
  const storage = join(proofRoot, "registry-storage");
  await mkdir(storage, { recursive: false });
  let child;
  let registryUrl;
  let config;
  let selectedPort;
  let captured = "";
  const start = async () => {
    if (child !== undefined && child.exitCode === null && child.signalCode === null) {
      throw new TypeError("Verdaccio is already running");
    }
    selectedPort ??= await unusedLoopbackPort();
    registryUrl = assertLoopbackRegistry(`http://127.0.0.1:${selectedPort}/`);
    config = join(proofRoot, "verdaccio.yaml");
    await writeFile(config, verdaccioConfiguration({ storage, port: selectedPort }), "utf8");
    child = spawn(
      process.execPath,
      [await verdaccioExecutable(), "--config", config, "--listen", `127.0.0.1:${selectedPort}`],
      {
        cwd: proofRoot,
        env: { ...process.env, NODE_PATH: "", VERDACCIO_APPDIR: proofRoot },
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    captured = "";
    const capture = (chunk) => {
      captured = `${captured}${chunk}`.slice(-16_384);
    };
    child.stdout.on("data", capture);
    child.stderr.on("data", capture);
    await waitUntilReady(registryUrl, child, () => captured);
  };
  try {
    await start();
  } catch (error) {
    if (child !== undefined) await stopProcess(child);
    throw error;
  }
  return frozen({
    get registryUrl() {
      return registryUrl;
    },
    storage,
    get config() {
      return config;
    },
    async restart() {
      await stopProcess(child);
      await start();
      return registryUrl;
    },
    async stop() {
      await stopProcess(child);
    },
    log() {
      return captured;
    },
  });
}

function npmArgs(command, registryUrl, extra = []) {
  return [command, ...extra, "--registry", assertLoopbackRegistry(registryUrl), "--json"];
}

async function npmJson(command, registryUrl, extra, options = {}) {
  const npmrc = options.npmrc;
  const result = await runRepositoryNpm(npmArgs(command, registryUrl, extra), {
    cwd: options.cwd,
    env: npmrc === undefined ? process.env : isolatedNpmEnvironment(npmrc),
  });
  if (result.code !== 0) {
    if (
      options.allowNotFound &&
      /(?:E404|404 Not Found)/u.test(`${result.stdout}\n${result.stderr}`)
    )
      return undefined;
    throw commandFailure("npm", npmArgs(command, registryUrl, extra), result);
  }
  try {
    const parsed = JSON.parse(result.stdout);
    return command === "view" && Array.isArray(parsed) && parsed.length === 1 ? parsed[0] : parsed;
  } catch (error) {
    throw new TypeError(`npm ${command} did not return JSON: ${asError(error).message}`);
  }
}

async function storageIdentity(storage) {
  const rows = await regularInventory(storage);
  return sha256(Buffer.from(rows.map((row) => `${row.path}\0${row.digest}`).join("\n")));
}

async function assertTextAbsent(root, forbidden, label, skippedPrefixes = []) {
  const walk = async (directory) => {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      const name = normalize(relative(root, path));
      if (skippedPrefixes.some((prefix) => name === prefix || name.startsWith(`${prefix}/`)))
        continue;
      if (entry.isDirectory()) await walk(path);
      else if (entry.isFile()) {
        if ((await readFile(path)).includes(forbidden))
          throw new TypeError(`${label} leaked into ${name}`);
      } else if (entry.isSymbolicLink()) {
        if ((await readlink(path, "utf8")).includes(forbidden.toString("utf8"))) {
          throw new TypeError(`${label} leaked into ${name}`);
        }
      } else throw new TypeError(`proof input contains a non-file entry: ${name}`);
    }
  };
  await walk(root);
}

async function assertPublishTokenConfined({ token, repository, staging, proofRoot, npmrc }) {
  await rm(npmrc, { force: false });
  const forbidden = Buffer.from(token);
  await Promise.all([
    assertTextAbsent(staging, forbidden, "temporary publish token"),
    assertTextAbsent(proofRoot, forbidden, "temporary publish token", ["native-probe"]),
  ]);
  const tracked = await runFile("git", ["grep", "-F", "--", token], { cwd: repository });
  if (tracked.code === 0)
    throw new TypeError("temporary publish token leaked into tracked repository source");
  if (tracked.code !== 1) throw commandFailure("git", ["grep", "-F", "--", "<redacted>"], tracked);
}

async function exactVersionMetadata(registryUrl, version, npmrc, allowNotFound = false) {
  return npmJson("view", registryUrl, [karstAcquisitionSpecifier(version), "dist", "--json"], {
    npmrc,
    allowNotFound,
  });
}

async function assertSynthesizedLatest(registryUrl, version, npmrc) {
  const tags = await npmJson("view", registryUrl, ["karst", "dist-tags", "--json"], { npmrc });
  if (
    tags === undefined ||
    tags === null ||
    typeof tags !== "object" ||
    Array.isArray(tags) ||
    JSON.stringify(Object.keys(tags)) !== JSON.stringify(["latest"]) ||
    tags.latest !== version
  ) {
    throw new TypeError(
      `karst must expose only Verdaccio's synthesized latest for ${version}; found ${JSON.stringify(tags)}`,
    );
  }
  return frozen({ latest: version });
}

async function acquireArchive({ registryUrl, version, destination, expectedIntegrity, npmrc }) {
  await mkdir(destination, { recursive: false });
  const result = await requireRepositoryNpm(
    npmArgs("pack", registryUrl, [
      karstAcquisitionSpecifier(version),
      "--ignore-scripts",
      "--pack-destination",
      destination,
    ]),
    { env: isolatedNpmEnvironment(npmrc) },
  );
  const packed = parsePackResult(result.stdout);
  const archive = join(destination, packed.filename);
  if (sha512(await readFile(archive)) !== expectedIntegrity) {
    throw new TypeError("registry-acquired archive differs from the exact packed archive");
  }
  return archive;
}

async function assertPackedPublicationInput(proofRoot, packed) {
  const archiveDirectory = await realpath(join(proofRoot, "archive"));
  const archive = await realpath(packed.archive);
  if (dirname(archive) !== archiveDirectory || basename(archive) !== packed.filename) {
    throw new TypeError("publication archive is not the proof's single packed staging result");
  }
  if (sha512(await readFile(archive)) !== packed.integrity) {
    throw new TypeError("publication archive bytes differ from the packed release identity");
  }
}

export async function publishExactArchive({ registry, proofRoot, release, packed }) {
  await assertPackedPublicationInput(proofRoot, packed);
  const registryUrl = assertLoopbackRegistry(registry.registryUrl);
  const npmrc = join(proofRoot, "registry-client.npmrc");
  await writeNpmrc(npmrc, registryUrl);
  const existing = await exactVersionMetadata(registryUrl, release.manifest.version, npmrc, true);
  if (existing !== undefined)
    throw new TypeError(`karst@${release.manifest.version} is already published`);
  const tag = temporaryDistTag(release.head);
  const publishToken = randomBytes(32).toString("base64url");
  const removedDistTags = [];
  await writeNpmrc(npmrc, registryUrl, publishToken);
  try {
    await requireRepositoryNpm(
      npmArgs("publish", registryUrl, [packed.archive, "--ignore-scripts", "--tag", tag]),
      { cwd: release.staging, env: isolatedNpmEnvironment(npmrc) },
    );
    const publishedTags = await npmJson("view", registryUrl, ["karst", "dist-tags", "--json"], {
      npmrc,
    });
    const expectedPublishedTags = {
      latest: release.manifest.version,
      [tag]: release.manifest.version,
    };
    const actualTagNames = Object.keys(publishedTags ?? {}).sort(compare);
    if (
      JSON.stringify(actualTagNames) !==
        JSON.stringify(Object.keys(expectedPublishedTags).sort(compare)) ||
      Object.entries(expectedPublishedTags).some(
        ([name, version]) => publishedTags[name] !== version,
      )
    ) {
      throw new TypeError(
        `karst publish created an unexpected dist-tag roster: ${JSON.stringify(publishedTags)}`,
      );
    }
    await requireRepositoryNpm(npmArgs("dist-tag", registryUrl, ["rm", "karst", tag]), {
      env: isolatedNpmEnvironment(npmrc),
    });
    removedDistTags.push(tag);
    await requireRepositoryNpm(npmArgs("dist-tag", registryUrl, ["rm", "karst", "latest"]), {
      env: isolatedNpmEnvironment(npmrc),
    });
    removedDistTags.push("latest");
  } finally {
    await assertPublishTokenConfined({
      token: publishToken,
      repository: release.repository,
      staging: release.staging,
      proofRoot,
      npmrc,
    });
  }
  await writeNpmrc(npmrc, registryUrl);
  const visibleDistTags = await assertSynthesizedLatest(
    registryUrl,
    release.manifest.version,
    npmrc,
  );
  const metadata = await exactVersionMetadata(registryUrl, release.manifest.version, npmrc);
  if (typeof metadata?.tarball !== "string")
    throw new TypeError("registry metadata has no tarball identity");
  const tarballUrl = new URL(metadata.tarball);
  if (
    metadata?.integrity !== packed.integrity ||
    metadata.shasum !== packed.shasum ||
    tarballUrl.host !== new URL(registryUrl).host ||
    !tarballUrl.pathname.endsWith(`/${packed.filename}`)
  ) {
    throw new TypeError("registry metadata does not identify the exact loopback archive");
  }
  const storageBeforeRestart = await storageIdentity(registry.storage);
  const acquiredBeforeRestart = await acquireArchive({
    registryUrl,
    version: release.manifest.version,
    destination: join(proofRoot, "acquired-before-restart"),
    expectedIntegrity: packed.integrity,
    npmrc,
  });
  const restartedUrl = assertLoopbackRegistry(await registry.restart());
  await writeNpmrc(npmrc, restartedUrl);
  await assertSynthesizedLatest(restartedUrl, release.manifest.version, npmrc);
  const storageAfterRestart = await storageIdentity(registry.storage);
  if (storageAfterRestart !== storageBeforeRestart)
    throw new TypeError("registry storage identity changed across restart");
  const acquiredAfterRestart = await acquireArchive({
    registryUrl: restartedUrl,
    version: release.manifest.version,
    destination: join(proofRoot, "acquired-after-restart"),
    expectedIntegrity: packed.integrity,
    npmrc,
  });
  const absentVersion = `0.0.0-dev.g${release.head === "f".repeat(40) ? "e".repeat(40) : "f".repeat(40)}`;
  if ((await exactVersionMetadata(restartedUrl, absentVersion, npmrc, true)) !== undefined) {
    throw new TypeError("absent private karst version resolved through an upstream registry");
  }
  return frozen({
    schema: "karst.standalone-registry-proof.v1",
    name: "karst",
    version: release.manifest.version,
    commit: release.head,
    registryUrl: restartedUrl,
    archive: packed.archive,
    archiveIntegrity: packed.integrity,
    archiveShasum: packed.shasum,
    storage: registry.storage,
    storageIdentity: storageAfterRestart,
    distTags: visibleDistTags,
    removedDistTags: frozen([...removedDistTags]),
    tagPolicy: "verdaccio-synthesized-latest-v1",
    acquiredBeforeRestart,
    acquiredAfterRestart,
  });
}

async function readJsonFile(path) {
  return JSON.parse(await readFile(path, "utf8"));
}

async function assertOutsideRoots(path, roots, label) {
  const candidate = await realpath(path);
  for (const root of roots) {
    const resolvedRoot = await realpath(root);
    if (candidate === resolvedRoot || candidate.startsWith(`${resolvedRoot}${sep}`)) {
      throw new TypeError(`${label} resolves inside a forbidden root: ${candidate}`);
    }
  }
  return candidate;
}

// Reviewed facts of the generated project policy, restated here so a template change shows up
// as a proof failure: packages whose install script the project denies and PGlite's undeclared
// optional `ws` edge.
const DENIED_PROJECT_LIFECYCLE_PACKAGES = frozen(["@google/genai"]);
const PROJECT_PGLITE_WS_EXTENSION = frozen({
  package: "@electric-sql/pglite@0.5.13",
  ws: "8.22.0",
});

function expectedProjectAllowScripts(policy) {
  const entries = policy.packages.map((name) => [name, true]);
  entries.sort(([left], [right]) => left.localeCompare(right));
  return Object.fromEntries([
    ...entries,
    ...DENIED_PROJECT_LIFECYCLE_PACKAGES.map((name) => [name, false]),
  ]);
}

/**
 * The pnpm workspace a created project must carry: the fixed overrides, then one per release
 * closure pin (release metadata `libraryPartition.pins`, in its order), the release graph's build
 * policy, and the release patches (a scoped key quoted, as YAML needs).
 */
export function expectedPnpmProjectPolicy(policy, releaseVersion, pins = []) {
  releaseCommit(releaseVersion);
  const expectedBuilds = [...policy.packages].sort((left, right) => left.localeCompare(right));
  return [
    "packages:",
    "  - .",
    "overrides:",
    `  'solid-js>@solidjs/signals': ${SOLID["@solidjs/signals"]}`,
    ...pins.map(
      (pin) => `  '${pin.parent}@${pin.parentVersion}>${pin.dependency}': ${pin.version}`,
    ),
    "packageExtensions:",
    `  '${PROJECT_PGLITE_WS_EXTENSION.package}':`,
    "    optionalDependencies:",
    `      ws: ${PROJECT_PGLITE_WS_EXTENSION.ws}`,
    "allowBuilds:",
    ...expectedBuilds.map((name) => `  ${name}: true`),
    ...DENIED_PROJECT_LIFECYCLE_PACKAGES.map((name) => `  '${name}': false`),
    ...(RELEASE_PATCHES.length === 0
      ? []
      : [
          "patchedDependencies:",
          ...RELEASE_PATCHES.map((patch) => {
            const key = `${patch.name}@${patch.version}`;
            return `  ${key.startsWith("@") ? `'${key}'` : key}: ${patch.path}`;
          }),
        ]),
    "minimumReleaseAgeExclude:",
    `  - karst@${releaseVersion}`,
    "",
  ].join("\n");
}

function assertNoCredentialConfiguration(text, label) {
  if (/(?:_authToken|_auth\b|username\s*=|password\s*=|token\s*=)/iu.test(text)) {
    throw new TypeError(`${label} contains a credential configuration`);
  }
}

export function assertNoForbiddenProjectInputs({
  manager,
  manifestText,
  npmrcText,
  policyText,
  lockText,
}) {
  const selectedManager = managerName(manager);
  let lock;
  try {
    lock = selectedManager === "npm" ? JSON.parse(lockText) : parseYaml(lockText);
  } catch (error) {
    throw new TypeError(
      `generated ${selectedManager} lockfile is invalid: ${asError(error).message}`,
    );
  }
  if (lock === null || typeof lock !== "object" || Array.isArray(lock)) {
    throw new TypeError(`generated ${selectedManager} lockfile is invalid`);
  }
  const projectText = `${manifestText}\n${npmrcText}\n${policyText}\n${JSON.stringify(lock)}`;
  const localProtocol = /(?:^|[^0-9A-Za-z._-])(?<protocol>workspace|link|file):/u.exec(projectText);
  if (localProtocol !== null) {
    throw new TypeError(
      `generated project contains forbidden ${localProtocol.groups.protocol}: input`,
    );
  }
  if (projectText.includes("@karst/")) {
    throw new TypeError("generated project contains forbidden @karst/ input");
  }
  return lock;
}

async function projectAuthority({ manager, projectPath, manifest, lockPath, karstPackage }) {
  const manifestBytes = Buffer.from(JSON.stringify(manifest));
  const lockBytes = await readFile(lockPath);
  const karstBytes = await readFile(join(karstPackage.packageRoot, "package.json"));
  const manifestDigest = sha256(manifestBytes);
  const lockDigest = sha256(lockBytes);
  const karstDigest = sha256(karstBytes);
  const identity = sha256(
    Buffer.from(
      JSON.stringify({
        manager,
        manifestDigest,
        lockDigest,
        karstVersion: karstPackage.manifest.version,
        karstDigest,
      }),
    ),
  );
  return frozen({
    manager,
    projectPath,
    manifestDigest,
    lockDigest,
    karstVersion: karstPackage.manifest.version,
    karstDigest,
    identity,
  });
}

export function assertFrozenReinstallIdentity({
  before,
  after,
  registryStorageBefore,
  registryStorageAfter,
}) {
  if (after.lockDigest !== before.lockDigest) {
    throw new TypeError("frozen reinstall lock digest changed");
  }
  if (after.installedAuthorityIdentity !== before.installedAuthorityIdentity) {
    throw new TypeError("frozen reinstall installed authority identity changed");
  }
  if (registryStorageAfter !== registryStorageBefore) {
    throw new TypeError("frozen reinstall registry storage identity changed");
  }
  return frozen({
    lockDigest: after.lockDigest,
    installedAuthorityIdentity: after.installedAuthorityIdentity,
    registryStorageIdentity: registryStorageAfter,
  });
}

/**
 * Check the ordinary project produced by the registry-acquired `karst
 * create`. This is deliberately a small installed-project identity: another check owns
 * the complete dependency authority, while this one proves that the project has a
 * real manager lock, installation and local executable to hand to it.
 */
export async function inspectCreatedProject({
  manager,
  projectPath,
  release,
  metadata,
  repositoryRoot,
  packed,
  registryUrl,
}) {
  const selectedManager = managerName(manager);
  const manifest = await readJsonFile(join(projectPath, "package.json"));
  const selectedRegistryUrl = assertLoopbackRegistry(registryUrl);
  const expectedPolicy = lifecyclePolicy(
    metadata,
    "generatedProject",
    await installedPackageNames(release),
  );
  if (
    manifest.name !== basename(projectPath) ||
    manifest.private !== true ||
    manifest.type !== "module"
  ) {
    throw new TypeError("generated project manifest is not an ordinary private ESM project");
  }
  const oppositeManager = selectedManager === "npm" ? "pnpm" : "npm";
  const expectedManagerRange = "11.x || 12.x";
  if (
    manifest.engines?.node !== ">=24.15.0 <25 || 26.x" ||
    manifest.engines?.[selectedManager] !== expectedManagerRange ||
    manifest.engines?.[oppositeManager] !== undefined
  ) {
    throw new TypeError(
      "generated project manager support policy differs from the selected manager",
    );
  }
  const createdWith = manifest.karst?.createdWith?.packageManager;
  const createdMatch = /^(npm|pnpm)@(\d+\.\d+\.\d+)$/u.exec(createdWith ?? "");
  if (
    createdMatch === null ||
    createdMatch[1] !== selectedManager ||
    createdMatch[2] !== PROJECT_MANAGERS[selectedManager]
  ) {
    throw new TypeError("generated project manager provenance differs from the selected manager");
  }
  if (manifest.dependencies?.karst !== release.manifest.version) {
    throw new TypeError("generated project does not depend on the exact running Karst release");
  }
  if (
    manifest.dependencies?.["@solidjs/signals"] !== SOLID["@solidjs/signals"] ||
    manifest.dependencies?.["solid-js"] !== SOLID["solid-js"]
  ) {
    throw new TypeError("generated project does not pin the selected Solid runtime");
  }
  if (
    manifest.devDependencies?.["@solidjs/babel-plugin"] !== SOLID["@solidjs/babel-plugin"] ||
    manifest.devDependencies?.["@solidjs/compiler"] !== SOLID["@solidjs/compiler"]
  ) {
    throw new TypeError("generated project does not pin the selected Solid compiler pair");
  }
  const directDependencies = {
    ...manifest.dependencies,
    ...manifest.devDependencies,
  };
  for (const [name, version] of Object.entries(directDependencies)) {
    if (!EXACT_PACKAGE_VERSION.test(version)) {
      throw new TypeError(`generated project dependency is not exact: ${name}@${version}`);
    }
  }
  const manifestText = await readFile(join(projectPath, "package.json"), "utf8");
  const npmrcPath = join(projectPath, ".npmrc");
  const npmrcText = await readFile(npmrcPath, "utf8");
  assertNoCredentialConfiguration(npmrcText, "generated project .npmrc");
  const policyPath = join(
    projectPath,
    selectedManager === "npm" ? ".npmrc" : "pnpm-workspace.yaml",
  );
  const policyText = selectedManager === "npm" ? npmrcText : await readFile(policyPath, "utf8");
  const lockPath = join(projectPath, PROJECT_LOCKFILES[selectedManager]);
  const lockText = await readFile(lockPath, "utf8");
  const lock = assertNoForbiddenProjectInputs({
    manager: selectedManager,
    manifestText,
    npmrcText,
    policyText,
    lockText,
  });
  if (lockText.includes("registry.npmjs.org/karst")) {
    throw new TypeError("generated lockfile resolves Karst through the public registry");
  }
  if (selectedManager === "npm") {
    const karstLock = lock.packages?.["node_modules/karst"];
    if (
      karstLock?.version !== release.manifest.version ||
      typeof karstLock?.resolved !== "string"
    ) {
      throw new TypeError("generated npm lockfile has no exact Karst package entry");
    }
    const resolved = new URL(karstLock.resolved);
    if (resolved.host !== new URL(selectedRegistryUrl).host) {
      throw new TypeError("generated npm lockfile resolves Karst outside the loopback registry");
    }
  } else if (!lockText.includes(`karst@${release.manifest.version}`)) {
    throw new TypeError("generated pnpm lockfile has no exact Karst package entry");
  }
  if (selectedManager === "npm") {
    if (manifest.overrides?.["@solidjs/signals"] !== SOLID["@solidjs/signals"]) {
      throw new TypeError(
        "generated npm project does not override the selected Solid signals runtime",
      );
    }
    if (
      JSON.stringify(manifest.allowScripts ?? {}) !==
      JSON.stringify(expectedProjectAllowScripts(expectedPolicy))
    ) {
      throw new TypeError("generated npm allowScripts policy differs from the release graph");
    }
    if (policyText !== `registry=${selectedRegistryUrl}\nstrict-allow-scripts=true\n`) {
      throw new TypeError(
        "generated npm policy is not the exact registry and strict script policy",
      );
    }
  } else {
    if (manifest.allowScripts !== undefined)
      throw new TypeError("pnpm project unexpectedly carries npm allowScripts");
    if (npmrcText !== `registry=${selectedRegistryUrl}\n`) {
      throw new TypeError("generated pnpm .npmrc is not the exact loopback registry configuration");
    }
    const expectedWorkspace = expectedPnpmProjectPolicy(
      expectedPolicy,
      release.manifest.version,
      metadata.libraryPartition?.pins ?? [],
    );
    if (policyText !== expectedWorkspace)
      throw new TypeError("generated pnpm allowBuilds policy differs from the release graph");
  }
  const lockStat = await stat(lockPath);
  if (!lockStat.isFile()) throw new TypeError("generated project lockfile is not a regular file");
  const modulesPath = join(projectPath, "node_modules");
  const modulesStat = await stat(modulesPath);
  if (!modulesStat.isDirectory())
    throw new TypeError("generated project has no ordinary node_modules directory");
  try {
    await lstat(join(projectPath, ".karst-create.incomplete"));
    throw new TypeError("generated project retained its incomplete creation marker");
  } catch (error) {
    if (error?.code !== "ENOENT") throw error;
  }
  const karstPackage = await installedManifest(projectPath, "karst");
  if (karstPackage.manifest.version !== release.manifest.version) {
    throw new TypeError("installed Karst version differs from the exact project dependency");
  }
  const forbiddenRoots = [repositoryRoot, release.staging, dirname(packed.archive)];
  await assertOutsideRoots(karstPackage.packageRoot, forbiddenRoots, "installed Karst package");
  const localBin = join(projectPath, "node_modules", ".bin", "karst");
  const karstRoot = await realpath(karstPackage.packageRoot);
  const installedLayout = await assertInstalledProductLayout({
    packageRoot: karstRoot,
    manifest: karstPackage.manifest,
    metadata,
  });
  const localBinStat = await lstat(localBin);
  // The selected Linux managers have different native bin layouts: npm uses
  // a package-link symlink, while pnpm uses an executable shell shim file.
  if (selectedManager === "pnpm") {
    if (!localBinStat.isFile() || (localBinStat.mode & 0o111) === 0) {
      throw new TypeError("generated pnpm project has no executable regular .bin/karst shim");
    }
  } else {
    if (!localBinStat.isSymbolicLink()) {
      throw new TypeError("generated npm project has no structural .bin/karst link");
    }
    const localBinTarget = await realpath(localBin);
    if (localBinTarget !== karstRoot && !localBinTarget.startsWith(`${karstRoot}${sep}`)) {
      throw new TypeError("local npm .bin/karst does not resolve to the installed Karst package");
    }
  }
  const localVersion = await runFile(localBin, ["create", "--version"], {
    cwd: projectPath,
    env: withRepositoryToolPath({
      ...process.env,
      NODE_PATH: "",
      npm_config_registry: selectedRegistryUrl,
      NPM_CONFIG_REGISTRY: selectedRegistryUrl,
    }),
  });
  if (localVersion.code !== 0)
    throw commandFailure(localBin, ["create", "--version"], localVersion);
  if (
    ![
      release.manifest.version,
      `${release.manifest.version}\n`,
      `${release.manifest.version}\r\n`,
    ].includes(localVersion.stdout)
  ) {
    throw new TypeError(
      `local .bin/karst create --version differs from ${release.manifest.version}`,
    );
  }
  const authority = await projectAuthority({
    manager: selectedManager,
    projectPath,
    manifest,
    lockPath,
    karstPackage,
  });
  return frozen({
    manager: selectedManager,
    managerVersion: createdMatch[2],
    projectPath,
    lockPath,
    manifestDigest: authority.manifestDigest,
    lockDigest: authority.lockDigest,
    installedAuthorityIdentity: authority.identity,
    karstVersion: karstPackage.manifest.version,
    karstPackageRoot: karstRoot,
    localBin,
    localBinVersion: release.manifest.version,
    installedLayout,
    npmrcPath,
    policy: expectedPolicy,
  });
}

async function copyProjectInputs(source, destination, manager) {
  await mkdir(destination, { recursive: false });
  const files = ["package.json", ".npmrc"];
  if (manager === "pnpm") files.push("pnpm-workspace.yaml");
  for (const file of files) await copyFile(join(source, file), join(destination, file));
  // The install reads the project's dependency patches: pnpm through `patchedDependencies`, npm
  // through the `postinstall` applier that sits beside them.
  if (RELEASE_PATCHES.length > 0) {
    await cp(join(source, "patches"), join(destination, "patches"), { recursive: true });
  }
}

async function addDependencyToProject(projectPath, name, version) {
  const path = join(projectPath, "package.json");
  const manifest = await readJsonFile(path);
  manifest.devDependencies = { ...manifest.devDependencies, [name]: version };
  await writeFile(path, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
}

async function approveFixtureInProject(projectPath, manager, fixture) {
  if (manager === "npm") {
    const path = join(projectPath, "package.json");
    const manifest = await readJsonFile(path);
    manifest.allowScripts = {
      ...manifest.allowScripts,
      [fixture.name]: true,
    };
    await writeFile(path, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
    return;
  }
  const path = join(projectPath, "pnpm-workspace.yaml");
  const text = await readFile(path, "utf8");
  const row = `  ${fixture.name}: true\n`;
  if (!text.includes("allowBuilds:\n") || text.includes(row)) {
    if (!text.includes(row))
      throw new TypeError("generated pnpm policy has no allowBuilds section");
    return;
  }
  await writeFile(path, text.replace("allowBuilds:\n", `allowBuilds:\n${row}`), "utf8");
}

async function assertMarkerExists(marker, label) {
  let markerStat;
  try {
    markerStat = await stat(marker);
  } catch (error) {
    if (error?.code === "ENOENT")
      throw new TypeError(`${label} did not execute its approved script`);
    throw error;
  }
  if (!markerStat.isFile()) throw new TypeError(`${label} marker is not a regular file`);
}

async function assertMarkerAbsent(marker, label) {
  try {
    await lstat(marker);
  } catch (error) {
    if (error?.code === "ENOENT") return;
    throw error;
  }
  throw new TypeError(`${label} marker executed unexpectedly`);
}

async function assertProjectScriptRefusal({
  manager,
  args,
  projectPath,
  marker,
  environment,
  stage,
}) {
  const result = await runProjectManager(manager, args, { cwd: projectPath, env: environment });
  if (result.code === 0)
    throw new TypeError(`${manager} ${stage} accepted an unapproved dependency script`);
  // A resolution failure (the fixture outside npm's cutoff or pnpm's own release age) is no
  // script refusal.
  if (
    /ETARGET|ENOVERSIONS|E404|ERR_PNPM_(?:MINIMUM_RELEASE_AGE_VIOLATION|NO_MATURE_MATCHING_VERSION)/u.test(
      result.stdout + result.stderr,
    )
  )
    throw commandFailure(manager, args, result);
  await assertMarkerAbsent(marker, `${manager} ${stage} unapproved dependency script`);
  return frozen({ stage, manager, command: frozen([manager, ...args]), code: result.code });
}

async function proveAdversarialProjectInstalls({
  manager,
  sourceProject,
  laneRoot,
  fixture,
  registryUrl,
  cacheDirectory,
  resolution,
}) {
  const initialProject = join(laneRoot, `${manager}-initial-script-refusal`);
  const frozenProject = join(laneRoot, `${manager}-frozen-script-refusal`);
  await copyProjectInputs(sourceProject, initialProject, manager);
  await copyProjectInputs(sourceProject, frozenProject, manager);
  await addDependencyToProject(initialProject, fixture.name, fixture.version);
  await addDependencyToProject(frozenProject, fixture.name, fixture.version);
  const npmrc = join(laneRoot, `${manager}-adversarial.npmrc`);
  await writeNpmrc(npmrc, registryUrl);
  const environment = isolatedManagerEnvironment({
    manager,
    npmrc,
    cacheDirectory,
    registryUrl,
    resolution,
  });
  const initialMarker = join(initialProject, "unapproved-initial.marker");
  const initial = await assertProjectScriptRefusal({
    manager,
    args: ["install"],
    projectPath: initialProject,
    marker: initialMarker,
    environment: { ...environment, KARST_SCRIPT_MARKER: initialMarker },
    stage: "initial install",
  });
  const setup = await runProjectManager(manager, ["install", "--ignore-scripts"], {
    cwd: frozenProject,
    env: environment,
  });
  if (setup.code !== 0) throw commandFailure(manager, ["install", "--ignore-scripts"], setup);
  await rm(join(frozenProject, "node_modules"), { recursive: true, force: true });
  const frozenMarker = join(frozenProject, "unapproved-frozen.marker");
  const frozenInstall = frozenInstallCommand(manager);
  const frozenResult = await assertProjectScriptRefusal({
    manager,
    args: frozenInstall.args,
    projectPath: frozenProject,
    marker: frozenMarker,
    environment: { ...environment, KARST_SCRIPT_MARKER: frozenMarker },
    stage: "frozen reinstall",
  });
  return frozen({ initial, frozen: frozenResult });
}

async function provePositiveProjectInstalls({
  manager,
  sourceProject,
  laneRoot,
  fixture,
  registryUrl,
  resolution,
}) {
  const positiveRoot = join(laneRoot, `${manager}-positive-script-control`);
  await mkdir(positiveRoot, { recursive: false });
  const initialProject = join(positiveRoot, "initial");
  const frozenProject = join(positiveRoot, "frozen");
  await copyProjectInputs(sourceProject, initialProject, manager);
  await copyProjectInputs(sourceProject, frozenProject, manager);
  await addDependencyToProject(initialProject, fixture.name, fixture.version);
  await addDependencyToProject(frozenProject, fixture.name, fixture.version);
  await approveFixtureInProject(initialProject, manager, fixture);
  await approveFixtureInProject(frozenProject, manager, fixture);
  const npmrc = join(positiveRoot, "positive.npmrc");
  await writeNpmrc(npmrc, registryUrl);
  const initialEnvironment = isolatedManagerEnvironment({
    manager,
    npmrc,
    cacheDirectory: join(positiveRoot, "initial-cache"),
    registryUrl,
    resolution,
  });
  const frozenEnvironment = isolatedManagerEnvironment({
    manager,
    npmrc,
    cacheDirectory: join(positiveRoot, "frozen-cache"),
    registryUrl,
    resolution,
  });
  const initialMarker = join(initialProject, "approved-initial.marker");
  const initialResult = await runProjectManager(manager, ["install"], {
    cwd: initialProject,
    env: { ...initialEnvironment, KARST_SCRIPT_MARKER: initialMarker },
  });
  if (initialResult.code !== 0) throw commandFailure(manager, ["install"], initialResult);
  await assertMarkerExists(initialMarker, `${manager} initial positive control`);
  const setupResult = await runProjectManager(manager, ["install", "--ignore-scripts"], {
    cwd: frozenProject,
    env: frozenEnvironment,
  });
  if (setupResult.code !== 0)
    throw commandFailure(manager, ["install", "--ignore-scripts"], setupResult);
  await rm(join(frozenProject, "node_modules"), { recursive: true, force: true });
  const frozenInstall = frozenInstallCommand(manager);
  const frozenMarker = join(frozenProject, "approved-frozen.marker");
  const frozenResult = await runProjectManager(manager, frozenInstall.args, {
    cwd: frozenProject,
    env: { ...frozenEnvironment, KARST_SCRIPT_MARKER: frozenMarker },
  });
  if (frozenResult.code !== 0) throw commandFailure(manager, frozenInstall.args, frozenResult);
  await assertMarkerExists(frozenMarker, `${manager} frozen positive control`);
  return frozen({
    manager,
    initial: frozen({
      command: frozen([manager, "install"]),
      marker: initialMarker,
      code: initialResult.code,
    }),
    frozen: frozen({
      command: frozen([manager, ...frozenInstall.args]),
      marker: frozenMarker,
      code: frozenResult.code,
    }),
  });
}

const SCRIPT_FIXTURE_NAME = "karst-script-policy-fixture";
const SCRIPT_FIXTURE_VERSION = "1.0.0";

const scriptMarkerSource = [
  'import { writeFile } from "node:fs/promises";',
  "const marker = process.env.KARST_SCRIPT_MARKER;",
  'if (marker) await writeFile(marker, "executed\\n");',
  "",
].join("\n");

const bootstrapBinSource = [
  "#!/usr/bin/env node",
  'import { writeFile } from "node:fs/promises";',
  "const binEntryMarker = process.env.KARST_BIN_ENTRY_MARKER;",
  "const marker = process.env.KARST_CREATE_MARKER;",
  'if (binEntryMarker) await writeFile(binEntryMarker, "entered\\n");',
  'if (marker) await writeFile(marker, "executed\\n");',
  "",
].join("\n");

async function writePublishedFixture(root, manifest, files) {
  const packageRoot = join(root, manifest.name);
  await mkdir(packageRoot, { recursive: true });
  await writeFile(
    join(packageRoot, "package.json"),
    `${JSON.stringify(manifest, null, 2)}\n`,
    "utf8",
  );
  for (const [path, content] of Object.entries(files)) {
    const destination = join(packageRoot, path);
    await mkdir(dirname(destination), { recursive: true });
    await writeFile(destination, content, {
      encoding: "utf8",
      mode: path.endsWith(".js") || path.endsWith(".mjs") ? 0o755 : 0o644,
    });
  }
  return packageRoot;
}

async function publishFixturePackages({ registryUrl, proofRoot, release }) {
  const fixturesRoot = join(proofRoot, "script-fixtures");
  await mkdir(fixturesRoot, { recursive: false });
  const scriptPackageRoot = await writePublishedFixture(
    fixturesRoot,
    {
      name: SCRIPT_FIXTURE_NAME,
      version: SCRIPT_FIXTURE_VERSION,
      type: "module",
      license: "UNLICENSED",
      scripts: { install: "node install-marker.mjs" },
      files: ["package.json", "install-marker.mjs"],
    },
    { "install-marker.mjs": scriptMarkerSource },
  );
  // Keep the adversarial `karst` version below the released version so
  // Verdaccio's unavoidable synthesized latest remains the product release.
  const adverseCommit = release.head === "0".repeat(40) ? "1".repeat(40) : "0".repeat(40);
  const adverseVersion = `0.0.0-dev.g${adverseCommit}`;
  const bootstrapPackageRoot = await writePublishedFixture(
    fixturesRoot,
    {
      name: "karst",
      version: adverseVersion,
      type: "module",
      license: "UNLICENSED",
      bin: { karst: "bin.mjs" },
      dependencies: { [SCRIPT_FIXTURE_NAME]: SCRIPT_FIXTURE_VERSION },
      files: ["package.json", "bin.mjs"],
    },
    { "bin.mjs": bootstrapBinSource },
  );
  const token = randomBytes(32).toString("base64url");
  const npmrc = join(fixturesRoot, "publisher.npmrc");
  const adverseTag = `karst-t2b-adversarial-${adverseCommit}`;
  await writeNpmrc(npmrc, registryUrl, token);
  try {
    await requireRepositoryNpm(npmArgs("publish", registryUrl, ["--ignore-scripts"]), {
      cwd: scriptPackageRoot,
      env: isolatedNpmEnvironment(npmrc),
    });
    await requireRepositoryNpm(
      npmArgs("publish", registryUrl, ["--ignore-scripts", "--tag", adverseTag]),
      {
        cwd: bootstrapPackageRoot,
        env: isolatedNpmEnvironment(npmrc),
      },
    );
    await requireRepositoryNpm(npmArgs("dist-tag", registryUrl, ["rm", "karst", adverseTag]), {
      env: isolatedNpmEnvironment(npmrc),
    });
  } finally {
    await rm(npmrc, { force: false });
  }
  await assertTextAbsent(proofRoot, Buffer.from(token), "temporary fixture publish token");
  return frozen({
    name: SCRIPT_FIXTURE_NAME,
    version: SCRIPT_FIXTURE_VERSION,
    bootstrapVersion: adverseVersion,
  });
}

async function proveBootstrapScriptAdversarial({
  manager,
  root,
  registryUrl,
  policy,
  fixture,
  cacheDirectory,
  resolution,
}) {
  const laneRoot = await mkdtemp(join(root, `${manager}-bootstrap-adversarial-`));
  const npmrc = join(laneRoot, "bootstrap.npmrc");
  await writeBootstrapNpmrc(npmrc, registryUrl);
  const binEntryMarker = join(laneRoot, "bin-entry-ran.marker");
  const createMarker = join(laneRoot, "create-ran.marker");
  const scriptMarker = join(laneRoot, "script-ran.marker");
  const command = bootstrapCommand({
    manager,
    version: fixture.bootstrapVersion,
    projectDirectory: "blocked-app",
    policy,
  });
  const environment = isolatedManagerEnvironment({
    manager,
    npmrc,
    cacheDirectory,
    registryUrl,
    resolution,
  });
  const result = await runBootstrapCommand(command, {
    cwd: laneRoot,
    env: {
      ...environment,
      KARST_BIN_ENTRY_MARKER: binEntryMarker,
      KARST_CREATE_MARKER: createMarker,
      KARST_SCRIPT_MARKER: scriptMarker,
    },
  });
  // The one-off acquisition runs with strict scripts off: it skips the unapproved
  // dependency script and still invokes the bin, whose normal result is part of the proof.
  await assertMarkerExists(binEntryMarker, `${manager} bootstrap adversarial bin entry`);
  await assertMarkerExists(createMarker, `${manager} bootstrap adversarial create`);
  await assertMarkerAbsent(scriptMarker, `${manager} bootstrap adversarial dependency script`);
  await assertMarkerAbsent(
    join(laneRoot, "blocked-app"),
    `${manager} bootstrap adversarial project`,
  );
  return frozen({
    manager,
    command,
    code: result.code,
    outcome: `continued-to-bin-${result.code === 0 ? "succeeded" : "failed"}`,
    dependencyScript: "denied-and-marker-absent",
  });
}

async function proveBootstrapScriptPositive({
  manager,
  root,
  registryUrl,
  policy,
  fixture,
  cacheDirectory,
  resolution,
}) {
  const laneRoot = await mkdtemp(join(root, `${manager}-bootstrap-positive-`));
  const npmrc = join(laneRoot, "bootstrap.npmrc");
  await writeBootstrapNpmrc(npmrc, registryUrl);
  const binEntryMarker = join(laneRoot, "bin-entry-ran.marker");
  const createMarker = join(laneRoot, "create-ran.marker");
  const scriptMarker = join(laneRoot, "script-ran.marker");
  const positivePolicy = extendLifecyclePolicy(policy, [fixture.name], "bootstrap-positive");
  const command = bootstrapCommand({
    manager,
    version: fixture.bootstrapVersion,
    projectDirectory: "positive-app",
    policy: positivePolicy,
  });
  const environment = isolatedManagerEnvironment({
    manager,
    npmrc,
    cacheDirectory,
    registryUrl,
    resolution,
  });
  const result = await runBootstrapCommand(command, {
    cwd: laneRoot,
    env: {
      ...environment,
      KARST_BIN_ENTRY_MARKER: binEntryMarker,
      KARST_CREATE_MARKER: createMarker,
      KARST_SCRIPT_MARKER: scriptMarker,
    },
  });
  if (result.code !== 0) throw commandFailure(command.command, command.args, result);
  await assertMarkerExists(binEntryMarker, `${manager} bootstrap positive control bin entry`);
  await assertMarkerExists(scriptMarker, `${manager} bootstrap positive control dependency`);
  await assertMarkerExists(createMarker, `${manager} bootstrap positive control create`);
  return frozen({ manager, command, code: result.code, policy: positivePolicy });
}

async function proveFrozenCreatedProjectReinstall({
  manager,
  project,
  registry,
  registryUrl,
  release,
  metadata,
  repositoryRoot,
  packed,
  cacheDirectory,
}) {
  const registryStorageBefore = await storageIdentity(registry.storage);
  await rm(join(project.projectPath, "node_modules"), { recursive: true, force: true });
  const restartedUrl = assertLoopbackRegistry(await registry.restart());
  if (restartedUrl !== registryUrl) {
    throw new TypeError("frozen reinstall registry URL changed across restart");
  }
  const registryStorageAfter = await storageIdentity(registry.storage);
  const command = frozenInstallCommand(manager);
  const npmrc = join(project.projectPath, ".npmrc");
  const environment = isolatedManagerEnvironment({
    manager,
    npmrc,
    cacheDirectory,
    registryUrl: restartedUrl,
  });
  const result = await runProjectManager(manager, command.args, {
    cwd: project.projectPath,
    env: environment,
  });
  if (result.code !== 0) throw commandFailure(manager, command.args, result);
  const reinstalledProject = await inspectCreatedProject({
    manager,
    projectPath: project.projectPath,
    release,
    metadata,
    repositoryRoot,
    packed,
    registryUrl: restartedUrl,
  });
  const identity = assertFrozenReinstallIdentity({
    before: project,
    after: reinstalledProject,
    registryStorageBefore,
    registryStorageAfter,
  });
  return frozen({
    command: frozen([manager, ...command.args]),
    code: result.code,
    registryUrl: restartedUrl,
    ...identity,
    project: reinstalledProject,
  });
}

async function provisionInstalledManagerRuntime({ project, manager, registryUrl }) {
  const managerVersion = PROJECT_MANAGERS[manager];
  const projectBin = join(project.projectPath, "node_modules", ".bin", manager);
  try {
    await lstat(projectBin);
    const existing = await runFile(projectBin, ["--version"], {
      cwd: project.projectPath,
      env: installedProjectEnvironment(project.projectPath, DEFAULT_REPOSITORY_ROOT),
    });
    if (existing.code !== 0 || existing.stdout.trim() !== managerVersion) {
      throw new TypeError(`generated project already has a different ${manager} executable`);
    }
    return frozen({ manager, version: managerVersion, source: "project-install", bin: projectBin });
  } catch (error) {
    if (error?.code !== "ENOENT") throw error;
  }

  const root = join(project.projectPath, ".karst-proof-manager");
  await mkdir(root, { recursive: false });
  await writeFile(
    join(root, "package.json"),
    `${JSON.stringify(
      {
        name: "karst-standalone-manager-runtime",
        private: true,
        dependencies: { [manager]: managerVersion },
      },
      null,
      2,
    )}\n`,
    "utf8",
  );
  const npmrc = join(root, ".npmrc");
  await writeNpmrc(npmrc, registryUrl);
  await requireRepositoryNpm(["install", "--ignore-scripts", "--no-package-lock", "--no-save"], {
    cwd: root,
    env: isolatedNpmEnvironment(npmrc),
  });
  const acquiredBin = await realpath(join(root, "node_modules", ".bin", manager));
  await symlink(acquiredBin, projectBin);
  const selected = await runFile(projectBin, ["--version"], {
    cwd: project.projectPath,
    env: installedProjectEnvironment(project.projectPath, DEFAULT_REPOSITORY_ROOT),
  });
  if (selected.code !== 0 || selected.stdout.trim() !== managerVersion) {
    throw new TypeError(`proof-local ${manager} executable differs from ${managerVersion}`);
  }
  return frozen({
    manager,
    version: managerVersion,
    source: "loopback-registry-exact-package",
    bin: normalize(relative(project.projectPath, acquiredBin)),
  });
}

async function proveNativeProjectBuild({ project, repositoryRoot }) {
  const source = nativeProjectSource();
  await writeFile(join(project.projectPath, "src", "app.tsx"), source, "utf8");
  const environment = installedProjectEnvironment(project.projectPath, repositoryRoot);
  // The project's own `build` script: `karst types && vite build`. A created project carries no
  // TypeScript compiler; the service's gate checks types.
  const karstBin = join(project.projectPath, "node_modules", ".bin", "karst");
  const types = await runFile(karstBin, ["types"], {
    cwd: project.projectPath,
    env: environment,
  });
  if (types.code !== 0) throw commandFailure(karstBin, ["types"], types);
  const buildBin = join(project.projectPath, "node_modules", ".bin", "vite");
  const build = await runFile(buildBin, ["build"], {
    cwd: project.projectPath,
    env: environment,
  });
  if (build.code !== 0) throw commandFailure(buildBin, ["build"], build);
  const outputInventory = await regularInventory(join(project.projectPath, "dist"));
  const receipt = assertNativeProjectBuild({
    source,
    typesCode: types.code,
    buildCode: build.code,
    outputs: outputInventory.map((entry) => entry.path),
  });
  return frozen({
    sourceDigest: sha256(Buffer.from(source)),
    types: frozen({ command: frozen(["node_modules/.bin/karst", "types"]), code: types.code }),
    build: frozen({ command: frozen(["node_modules/.bin/vite", "build"]), code: build.code }),
    ...receipt,
  });
}

export async function fetchPublishedProject(browserUrl) {
  const htmlResponse = await fetch(browserUrl);
  if (htmlResponse.status !== 200)
    throw new TypeError(`project browser returned ${htmlResponse.status}`);
  const html = await htmlResponse.text();
  const payload = /data-project-bootstrap>([^<]+)<\/script>/u.exec(html)?.[1];
  if (payload === undefined) throw new TypeError("project browser bootstrap payload is missing");
  const bootstrap = JSON.parse(payload);
  if (
    typeof bootstrap.browserClientId !== "string" ||
    typeof bootstrap.paths?.snapshot !== "string"
  ) {
    throw new TypeError("project browser bootstrap payload is malformed");
  }
  const snapshotResponse = await fetch(new URL(bootstrap.paths.snapshot, browserUrl), {
    headers: { "x-karst-project-client": bootstrap.browserClientId },
  });
  if (snapshotResponse.status !== 200) {
    throw new TypeError(
      `project snapshot returned ${snapshotResponse.status}: ${await snapshotResponse.text()}`,
    );
  }
  const snapshot = await snapshotResponse.json();
  const release = snapshot.release;
  if (release === null || typeof release !== "object")
    throw new TypeError("project snapshot has no release");
  const authorityHeaders = {
    "x-karst-project-id": release.projectId,
    "x-karst-project-version": release.versionId,
    "x-karst-project-publication": release.publicationRef,
    "x-karst-project-revision": release.revision?.digest,
    "x-karst-project-stylesheet": release.stylesheet?.digest,
  };
  const revisionResponse = await fetch(new URL(release.revision.path, browserUrl), {
    headers: authorityHeaders,
  });
  if (revisionResponse.status !== 200)
    throw new TypeError(`project revision returned ${revisionResponse.status}`);
  const revisionBytes = Buffer.from(await revisionResponse.arrayBuffer());
  const revision = JSON.parse(revisionBytes.toString("utf8"));
  const moduleResponse = await fetch(new URL(revision.cold.url, browserUrl));
  if (moduleResponse.status !== 200)
    throw new TypeError(`project module returned ${moduleResponse.status}`);
  const moduleBytes = Buffer.from(await moduleResponse.arrayBuffer());
  const stylesheetResponse = await fetch(new URL(release.stylesheet.path, browserUrl), {
    headers: authorityHeaders,
  });
  if (stylesheetResponse.status !== 200)
    throw new TypeError(`project stylesheet returned ${stylesheetResponse.status}`);
  const stylesheetBytes = Buffer.from(await stylesheetResponse.arrayBuffer());
  return frozen({
    versionId: release.versionId,
    publicationRef: release.publicationRef,
    revisionDigest: release.revision.digest,
    stylesheetDigest: release.stylesheet.digest,
    revisionBytes,
    moduleBytes,
    stylesheetBytes,
  });
}

/**
 * The publications accepted history holds for `accepted` inspection receipts, built by the
 * checkout's reader (the release's own commit). The read-only open takes the project lease, so the
 * installed service must be stopped.
 */
export async function readInstalledPublications(projectPath, accepted) {
  const { tsImport } = await import("tsx/esm/api");
  const [{ openProjectAcceptedHistoryReadOnly }, { publicationAtReadOnly }] = await Promise.all([
    tsImport("../../packages/project-service/src/accepted-history-read-only.ts", import.meta.url),
    tsImport("../../packages/project-service/src/publication-store.ts", import.meta.url),
  ]);
  const history = await openProjectAcceptedHistoryReadOnly({
    root: projectPath,
    karstDirectory: join(projectPath, ".karst"),
  });
  try {
    const wanted = new Map(accepted.map((receipt) => [canonicalJson(receipt.head), receipt]));
    const found = new Map();
    let cursor;
    do {
      const page = await history.readHistoryPage({ limit: 100, ...(cursor && { cursor }) });
      for (const { annotation } of page.entries) {
        const { head } = await history.loadAcceptedRevision(annotation.accepted);
        const key = canonicalJson(head);
        const receipt = wanted.get(key);
        if (receipt === undefined || found.has(key)) continue;
        const publication = await publicationAtReadOnly(history, { ...annotation.accepted, head });
        if (publication.receipt.publicationRef !== receipt.publicationRef) {
          throw new TypeError(`accepted history publication differs at seq ${head.seq}`);
        }
        found.set(key, publication);
      }
      cursor = page.nextCursor;
    } while (cursor !== null && found.size < wanted.size);
    return accepted.map((receipt) => {
      const publication = found.get(canonicalJson(receipt.head));
      if (publication === undefined)
        throw new TypeError(`accepted history has no revision at seq ${receipt.head.seq}`);
      return publication;
    });
  } finally {
    await history.close();
  }
}

async function readAtomicPayload(path, label) {
  const envelope = await readJsonFile(path);
  if (
    envelope === null ||
    typeof envelope !== "object" ||
    envelope.payload === null ||
    typeof envelope.payload !== "object"
  ) {
    throw new TypeError(`${label} has no atomic payload`);
  }
  return envelope.payload;
}

export async function installedPgliteWorker(projectPath) {
  const state = await readAtomicPayload(
    join(projectPath, ".karst", "state", "lifecycle", "pglite-infrastructure.json"),
    "installed PGlite infrastructure state",
  );
  if (
    state.phase?.kind !== "ready" ||
    !Number.isSafeInteger(state.phase.owner?.processId) ||
    state.phase.owner.processId <= 0 ||
    !Number.isSafeInteger(state.incarnation) ||
    state.incarnation <= 0 ||
    state.dataDirectory?.identity === undefined
  ) {
    throw new TypeError("installed PGlite infrastructure is not ready with exact worker evidence");
  }
  return frozen({
    processId: state.phase.owner.processId,
    incarnation: state.incarnation,
    dataDirectoryIdentity: canonicalJson(state.dataDirectory.identity),
  });
}

async function installedApplicationManifest(projectPath, accepted) {
  const state = await readAtomicPayload(
    join(projectPath, ".karst", "state", "lifecycle", "local-process.json"),
    "installed application lifecycle state",
  );
  const manifest = state.phase?.kind === "active" ? state.phase.active?.manifest : undefined;
  if (
    manifest?.acceptedVersionId !== accepted.versionId ||
    manifest.endpoint?.host !== "127.0.0.1" ||
    !Number.isSafeInteger(manifest.endpoint?.port) ||
    typeof manifest.token !== "string" ||
    manifest.token.length === 0
  ) {
    throw new TypeError(
      "installed application manifest differs from the accepted database revision",
    );
  }
  return manifest;
}

async function invokeInstalledServer(projectPath, accepted, modulePath, exportName, args) {
  const manifest = await installedApplicationManifest(projectPath, accepted);
  const response = await fetch(
    `http://${manifest.endpoint.host}:${manifest.endpoint.port}/${modulePath}/${exportName}`,
    {
      method: "POST",
      headers: {
        authorization: `Bearer ${manifest.token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify(args),
    },
  );
  const text = await response.text();
  let body;
  try {
    body = JSON.parse(text);
  } catch (error) {
    throw new TypeError(`${exportName} returned non-JSON: ${text}`, { cause: error });
  }
  if (response.status !== 200 || body?.ok !== true) {
    throw new TypeError(`${exportName} failed (${response.status}): ${text}`);
  }
  return body.value;
}

function connectUnixSocket(path) {
  return new Promise((resolveConnect, rejectConnect) => {
    const socket = createConnection(path);
    const fail = (error) => {
      socket.destroy();
      rejectConnect(error);
    };
    socket.once("error", fail);
    socket.once("connect", () => {
      socket.off("error", fail);
      socket.setNoDelay(true);
      resolveConnect(socket);
    });
  });
}

function socketByteReader(socket) {
  let buffer = Buffer.alloc(0);
  let ended = false;
  let failure;
  let wake;
  const signal = () => {
    const pending = wake;
    wake = undefined;
    pending?.();
  };
  socket.on("data", (chunk) => {
    buffer = Buffer.concat([buffer, chunk]);
    signal();
  });
  socket.once("end", () => {
    ended = true;
    signal();
  });
  socket.once("close", () => {
    ended = true;
    signal();
  });
  socket.once("error", (error) => {
    failure = error;
    signal();
  });
  const awaitBytes = async () => {
    if (failure !== undefined) throw failure;
    if (ended) throw new Error("installed project socket closed before its reply");
    await new Promise((resolveWake, rejectWake) => {
      let timer;
      wake = () => {
        clearTimeout(timer);
        resolveWake();
      };
      timer = setTimeout(() => {
        if (wake !== undefined) wake = undefined;
        rejectWake(new Error("installed project socket reply timed out"));
      }, 15_000);
    });
  };
  return frozen({
    async line(maxBytes = 1024 * 1024) {
      for (;;) {
        const newline = buffer.indexOf(0x0a);
        if (newline >= 0) {
          const line = buffer.subarray(0, newline);
          buffer = buffer.subarray(newline + 1);
          return line;
        }
        if (buffer.length > maxBytes)
          throw new TypeError("installed project socket line is oversized");
        await awaitBytes();
      }
    },
    async bytes(length) {
      while (buffer.length < length) await awaitBytes();
      const value = buffer.subarray(0, length);
      buffer = buffer.subarray(length);
      return value;
    },
  });
}

async function installedControlRequest(projectPath, request) {
  const control = await connectUnixSocket(
    join(installedSocketsDirectory(projectPath), "control.sock"),
  );
  const controlReader = socketByteReader(control);
  control.end(
    `${JSON.stringify({ protocol: "project-control", revision: PROJECT_CONTROL_REVISION, ...request })}\n`,
  );
  try {
    return JSON.parse((await controlReader.line()).toString("utf8"));
  } finally {
    control.destroy();
  }
}

async function attachInstalledAgent(projectPath, accepted) {
  const attached = await installedControlRequest(projectPath, { method: "attach-agent" });
  const credential = assertInstalledAgentAttachment(attached, accepted);
  const socket = await connectUnixSocket(
    join(installedSocketsDirectory(projectPath), "agent.sock"),
  );
  const reader = socketByteReader(socket);
  socket.write(
    `${JSON.stringify({
      protocol: "project-agent",
      revision: 1,
      credential,
    })}\n`,
  );
  const handshake = JSON.parse((await reader.line(64 * 1024)).toString("utf8"));
  if (handshake?.ok !== true) {
    socket.destroy();
    throw new TypeError(`installed project agent handshake failed: ${JSON.stringify(handshake)}`);
  }
  const send = (message) => {
    const body = Buffer.from(canonicalJson({ revision: 1, kind: "jsonrpc", message }), "utf8");
    const header = Buffer.allocUnsafe(4);
    header.writeUInt32BE(body.length, 0);
    socket.write(Buffer.concat([header, body]));
  };
  const receive = async (id) => {
    for (;;) {
      const header = await reader.bytes(4);
      const length = header.readUInt32BE(0);
      if (length === 0 || length > 64 * 1024 * 1024)
        throw new TypeError("installed MCP frame is oversized");
      const body = await reader.bytes(length);
      const envelope = JSON.parse(body.toString("utf8"));
      if (!body.equals(Buffer.from(canonicalJson(envelope), "utf8"))) {
        throw new TypeError("installed MCP frame is not canonical JSON");
      }
      if (envelope?.revision !== 1 || envelope.kind !== "jsonrpc") {
        throw new TypeError("installed MCP frame envelope is invalid");
      }
      if (envelope.message?.id === id) return envelope.message;
    }
  };
  const request = async (id, method, params) => {
    const pending = receive(id);
    send({ jsonrpc: "2.0", id, method, ...(params === undefined ? {} : { params }) });
    const message = await pending;
    if (message.error !== undefined)
      throw new TypeError(`installed MCP error: ${JSON.stringify(message.error)}`);
    return message.result;
  };
  await request(1, "initialize", {
    protocolVersion: "2024-11-05",
    capabilities: {},
    clientInfo: { name: "karst-installed-proof", version: "1" },
  });
  send({ jsonrpc: "2.0", method: "notifications/initialized" });
  const tools = await request(2, "tools/list");
  if (
    !Array.isArray(tools?.tools) ||
    !tools.tools.some((tool) => tool?.name === "cleanup_database")
  ) {
    socket.destroy();
    throw new TypeError("installed MCP surface does not advertise cleanup_database");
  }
  let invocation = 0;
  return frozen({
    async cleanup(planId) {
      invocation += 1;
      const result = await request(2 + invocation, "tools/call", {
        name: "cleanup_database",
        arguments: { cleanupId: planId },
        _meta: {
          "io.karst/invocation": {
            revision: 1,
            id: `ati1_b3:${invocation.toString(16).padStart(32, "0")}`,
          },
        },
      });
      const text = result?.content?.[0]?.type === "text" ? result.content[0].text : undefined;
      if (typeof text !== "string")
        throw new TypeError("installed MCP cleanup returned no text payload");
      return JSON.parse(text);
    },
    // Closing the socket only retires the grant; the service holds it, and the agent-writer
    // binding, until the attaching caller presents the credential on control detach.
    async close() {
      socket.destroy();
      const detached = await installedControlRequest(projectPath, {
        method: "detach-agent",
        attachmentId: attached.result.attachment.attachmentId,
        credential,
      });
      if (detached?.ok !== true || detached.result?.kind !== "detach") {
        throw new TypeError("installed project agent detach was refused");
      }
    },
  });
}

function assertRetainedInstalledServing(status, prior) {
  const { delivery, application, promotion } = status;
  if (
    delivery.kind !== "served" ||
    application.kind !== "active" ||
    promotion.kind !== "served" ||
    promotion.availability !== "active" ||
    [delivery, application, promotion].some(
      (served) => !sameAcceptedHead(served.acceptedHead, prior.head),
    )
  ) {
    throw new TypeError("installed revision retained served head differs from the accepted head");
  }
  if (
    application.publicationRef !== promotion.publicationRef ||
    application.versionId !== promotion.versionId
  ) {
    throw new TypeError("installed revision retained application and promotion identities differ");
  }
}

function installedRevisionTransition(status, prior, minimumSeq) {
  let served;
  try {
    served = assertServedProjectStatus(status);
  } catch {}
  if (served !== undefined) {
    if (
      served.head.sessionId !== prior.head.sessionId ||
      served.head.walEpoch !== prior.head.walEpoch
    ) {
      throw new TypeError("installed successor changed session or WAL epoch");
    }
    return served.head.seq >= minimumSeq ? frozen({ kind: "served", receipt: served }) : null;
  }
  const { confirmation, bindingPhase, correspondence } = status;
  if (confirmation.kind === "none") {
    if (bindingPhase === "awaiting-confirmation") {
      throw new TypeError("installed revision has an awaiting phase without an exact confirmation");
    }
    return null;
  }
  if (confirmation.kind !== "required") {
    throw new TypeError("installed revision exposed an unsupported confirmation state");
  }
  if (status.saved.kind !== "captured") {
    throw new TypeError("installed workspace confirmation has no exact saved candidate identity");
  }
  const saved = status.saved.revision;
  const candidate = confirmation.candidateKey.workspace;
  // A newer save supersedes the held candidate; wait for its own.
  if (
    ["attachmentId", "bindingIncarnation", "generation", "contentId"].some(
      (field) => saved[field] !== candidate[field],
    )
  ) {
    return null;
  }
  const source = status.sourceSynchronization;
  if (
    bindingPhase === "deriving" &&
    source.kind === "held" &&
    (correspondence === "synchronized" || correspondence === "held")
  ) {
    return null;
  }
  if (
    bindingPhase !== "awaiting-confirmation" ||
    correspondence !== "held" ||
    source.kind !== "held"
  ) {
    throw new TypeError(
      `installed workspace confirmation is not in the exact held phase: ${bindingPhase}; ${correspondence}; ${source.kind}`,
    );
  }
  if (!sameAcceptedHead(status.session.head, prior.head)) {
    throw new TypeError("installed revision confirmation session differs from the accepted head");
  }
  assertRetainedInstalledServing(status, prior);
  if (
    !sameAcceptedHead(source.acceptedHead, prior.head) ||
    !sameAcceptedHead(confirmation.candidateKey.head, prior.head)
  ) {
    throw new TypeError("installed revision confirmation basis differs from the accepted head");
  }
  return frozen({
    kind: "confirmation",
    patchId: confirmation.patchId,
    candidateKey: confirmation.candidateKey,
  });
}

/** Confirm exact held revisions through the human boundary until the requested successor serves. */
export async function settleInstalledRevision({
  prior,
  minimumSeq = prior?.head?.seq + 1,
  waitForTransition,
  confirm,
  deadline = Date.now() + 90_000,
}) {
  if (
    !Number.isSafeInteger(prior?.head?.seq) ||
    !Number.isSafeInteger(minimumSeq) ||
    minimumSeq <= prior.head.seq ||
    typeof waitForTransition !== "function" ||
    typeof confirm !== "function" ||
    !Number.isFinite(deadline)
  ) {
    throw new TypeError("installed revision settlement input is invalid");
  }
  const confirmed = new Set();
  while (Date.now() < deadline) {
    const status = await waitForTransition((inspection) => {
      const transition = installedRevisionTransition(inspection, prior, minimumSeq);
      return (
        transition?.kind === "served" ||
        (transition?.kind === "confirmation" && !confirmed.has(transition.patchId))
      );
    }, deadline);
    const transition = installedRevisionTransition(status, prior, minimumSeq);
    if (transition?.kind === "served") return transition.receipt;
    if (transition?.kind !== "confirmation" || confirmed.has(transition.patchId)) {
      throw new TypeError("installed revision transition changed after inspection");
    }
    const reply = await confirm(transition);
    const outcome = reply?.ok === true ? reply.result?.outcome?.kind : undefined;
    if (reply?.result?.kind !== "confirmation" || !/^(?:accepted|reconciling)$/u.test(outcome)) {
      throw new TypeError(
        `installed control confirmation did not accept the held revision: ${JSON.stringify(reply)}`,
      );
    }
    confirmed.add(transition.patchId);
  }
  throw new Error(`installed revision did not serve seq ${minimumSeq} before its deadline`);
}

/**
 * Save authored sources as native edits and settle the next served revision after `prior`,
 * confirming exact held revisions over the control socket. Returns the served receipt.
 */
export async function advanceInstalledRevision(
  running,
  prior,
  name,
  sources,
  deadline = Date.now() + 180_000,
) {
  for (const source of sources) {
    await writeFile(join(running.project.projectPath, source.path), source.source, "utf8");
  }
  return settleInstalledRevision({
    prior,
    deadline,
    waitForTransition: (predicate, until) =>
      waitForInstalledStatus(
        running,
        `installed ${name} revision`,
        (status) => (predicate(status) ? status : undefined),
        until,
      ),
    confirm: ({ patchId, candidateKey }) =>
      installedControlRequest(running.project.projectPath, {
        method: "confirm",
        patchId,
        candidateKey,
      }),
  });
}

/** Replace `delivery` in the project's `karst.config.json`; `undefined` removes the key. */
export async function writeInstalledProjectDelivery(projectPath, delivery) {
  const path = join(projectPath, "karst.config.json");
  const configuration = JSON.parse(await readFile(path, "utf8"));
  if (delivery === undefined) delete configuration.delivery;
  else configuration.delivery = delivery;
  await writeFile(path, `${JSON.stringify(configuration, null, 2)}\n`, "utf8");
  return configuration;
}

async function advanceInstalledDatabaseRevision(running, prior, name, sources) {
  const started = Date.now();
  const accepted = await advanceInstalledRevision(running, prior, `database ${name}`, sources);
  return frozen({
    name,
    durationMs: Date.now() - started,
    accepted,
    worker: await installedPgliteWorker(running.project.projectPath),
  });
}

async function requestInstalledDatabaseCleanup(running, accepted, planId) {
  const agent = await attachInstalledAgent(running.project.projectPath, accepted);
  try {
    const held = await agent.cleanup(planId);
    if (
      held?.outcome !== "confirmation-required" ||
      held.operationId === null ||
      held.preview?.plan?.cleanupId !== planId ||
      held.preview?.activeVersionId !== accepted.versionId ||
      !held.preview.plan.columns?.some((column) => column?.field === "note") ||
      !Array.isArray(held.preview.blockingRevisions)
    ) {
      throw new TypeError(`installed MCP cleanup preview is invalid: ${JSON.stringify(held)}`);
    }
    const confirmed = await runFile(running.project.localBin, ["confirm", held.operationId], {
      cwd: running.project.projectPath,
      env: running.environment,
      timeout: 90_000,
    });
    if (
      confirmed.code !== 0 ||
      !confirmed.stdout.includes("confirmation: database-cleanup") ||
      !confirmed.stdout.includes("database-cleanup: completed") ||
      !confirmed.stdout.includes(`operation: ${held.operationId}`)
    ) {
      throw commandFailure(running.project.localBin, ["confirm", held.operationId], confirmed);
    }
    const observed = await agent.cleanup(planId);
    if (observed?.outcome !== "completed" || observed.operationId !== held.operationId) {
      throw new TypeError("installed MCP did not observe the CLI-confirmed cleanup operation");
    }
    return frozen({
      planId,
      operationId: held.operationId,
      requestedBy: "mcp",
      confirmedBy: "installed-cli",
      blockingRevisions: frozen([...held.preview.blockingRevisions]),
      outcome: "completed",
      deletedField: "note",
    });
  } finally {
    await agent.close();
  }
}

export async function createUnavailableWatchmanGuard(projectPath) {
  const root = join(projectPath, ".karst", "proof", "watchman-unavailable");
  const binDirectory = join(root, "bin");
  const markerPath = join(root, "attempted.log");
  await mkdir(binDirectory, { recursive: true });
  const executablePath = join(binDirectory, "watchman");
  await writeFile(
    executablePath,
    ["#!/bin/sh", 'printf "%s\\n" "$*" >> "$KARST_T9D_WATCHMAN_GUARD_MARKER"', "exit 127", ""].join(
      "\n",
    ),
    { encoding: "utf8", mode: 0o755 },
  );
  await chmod(executablePath, 0o755);
  return frozen({ binDirectory, executablePath, markerPath });
}

export async function assertUnusedWatchmanGuard(guard) {
  try {
    const attempts = await readFile(guard.markerPath, "utf8");
    throw new TypeError(`external Watchman executable was attempted: ${attempts.trim()}`);
  } catch (error) {
    if (error?.code !== "ENOENT") throw error;
  }
  return frozen({ executable: "watchman", attempted: false });
}

/**
 * The acquired ecosystem candidate `published`'s served revision names, and the bytes the running
 * service serves at its module URL. {@link assertEcosystemPublicationBytes} binds them to history.
 */
export async function servedEcosystemModule(project, browserUrl, published) {
  const digest = JSON.parse(published.revisionBytes.toString("utf8")).ecosystemCandidateDigest;
  if (typeof digest !== "string")
    throw new TypeError("served revision names no ecosystem candidate");
  const candidate = await readJsonFile(
    join(
      project.projectPath,
      ".karst",
      "state",
      "ecosystem-material",
      "candidates",
      `${digest.replace(":", "-")}.json`,
    ),
  );
  const served = await fetch(new URL(candidate.ecosystemModuleUrl, browserUrl));
  if (served.status !== 200)
    throw new TypeError(`served ecosystem module returned ${served.status}`);
  return frozen({ candidate, servedBytes: Buffer.from(await served.arrayBuffer()) });
}

/** The service's control `inspect` status, or `null` while it reports `starting`. */
async function installedControlStatus(projectPath) {
  const reply = await installedControlRequest(projectPath, { method: "inspect" });
  if (reply?.ok === true && reply.result?.kind === "starting") return null;
  if (reply?.ok !== true || reply.result?.kind !== "inspect") {
    throw new TypeError(`installed control inspect was refused: ${JSON.stringify(reply)}`);
  }
  return reply.result.status;
}

/**
 * Poll the service's control status every 20 ms until `select(status)` returns a value; a
 * throwing `select` ends the wait.
 */
async function waitForInstalledStatus(running, label, select, deadline = Date.now() + 90_000) {
  let last = null;
  while (Date.now() < deadline) {
    if (running.child.exitCode !== null || running.child.signalCode !== null) {
      throw new Error(`installed project service exited during ${label}: ${running.log()}`);
    }
    last = await installedControlStatus(running.project.projectPath);
    const selected = last === null ? undefined : select(last);
    if (selected !== undefined) return selected;
    await new Promise((resolveWait) => setTimeout(resolveWait, 20));
  }
  throw new Error(`${label} did not converge: ${JSON.stringify(last)}\n${running.log()}`);
}

/** Wait until the service serves an accepted head at `minimumSeq` or later. */
export function inspectInstalledProjectService(
  running,
  minimumSeq = 0,
  deadline = Date.now() + 90_000,
) {
  const diagnosticBaseline = running.log();
  return waitForInstalledStatus(
    running,
    `installed seq ${minimumSeq}`,
    (status) => {
      try {
        const receipt = assertServedProjectStatus(status);
        if (receipt.head.seq >= minimumSeq) return frozen({ receipt, status });
      } catch {
        // The service has not yet converged to one saved and served head.
      }
      const refusal = installedProjectRefusalSince(running.log(), diagnosticBaseline);
      if (refusal !== null) {
        throw new Error(`installed project service refused seq ${minimumSeq}: ${refusal}`);
      }
      return undefined;
    },
    deadline,
  );
}

export function waitForInstalledProjectControl({ child, marker, output, deadline }) {
  return new Promise((resolveControl, rejectControl) => {
    let settled = false;
    let timeoutId;
    const cleanup = () => {
      child.stdout.off("data", onData);
      child.off("exit", onExit);
      child.off("error", onError);
      if (timeoutId !== undefined) clearTimeout(timeoutId);
    };
    const fail = (error) => {
      if (settled) return;
      settled = true;
      cleanup();
      rejectControl(error);
    };
    const succeed = () => {
      if (settled) return;
      settled = true;
      cleanup();
      resolveControl();
    };
    const markerLine = marker.endsWith("\n") ? marker.slice(0, -1) : marker;
    const hasMarker = (text) =>
      text
        .split("\n")
        .some((line, index, lines) => index < lines.length - 1 && line === markerLine);
    const onData = () => {
      if (hasMarker(output())) succeed();
    };
    const onExit = (code, signal) => {
      fail(
        new Error(
          `installed project service exited before control readiness (code=${code} signal=${signal ?? "none"})`,
        ),
      );
    };
    const onError = (error) =>
      fail(
        new Error(
          `installed project service failed before control readiness: ${asError(error).message}`,
        ),
      );
    child.stdout.on("data", onData);
    child.once("exit", onExit);
    child.once("error", onError);
    onData();
    if (!settled && (child.exitCode !== null || child.signalCode !== null)) {
      onExit(child.exitCode, child.signalCode);
    }
    const remaining = deadline - Date.now();
    if (!settled && remaining <= 0) {
      fail(
        new Error("installed project service did not publish control before the startup deadline"),
      );
    } else if (!settled) {
      timeoutId = setTimeout(() => {
        fail(
          new Error(
            "installed project service did not publish control before the startup deadline",
          ),
        );
      }, remaining);
    }
  });
}

async function assertCheckoutReadDenied({ environment, repositoryRoot, projectPath }) {
  const forbidden = join(repositoryRoot, "AGENTS.md");
  const program = `import { readFileSync } from "node:fs"; readFileSync(${JSON.stringify(forbidden)});`;
  const invocation = checkoutDeniedInvocation(repositoryRoot, process.execPath, [
    "--input-type=module",
    "--eval",
    program,
  ]);
  const result = await runFile(invocation.command, invocation.args, {
    cwd: projectPath,
    env: environment,
  });
  if (result.code === 0 || !`${result.stderr}\n${result.stdout}`.includes("ENOENT")) {
    throw new TypeError("checkout-denied service environment can still read the selected checkout");
  }
  return frozen({ path: forbidden, outcome: "ENOENT", isolation: BUBBLEWRAP });
}

export async function startInstalledProjectService({
  project,
  repositoryRoot,
  denyCheckout = false,
  executableGuard,
  observer,
  measurement,
  openingOracle,
  startupTimeoutMs = 180_000,
}) {
  // Recovery validates the complete accepted-history closure before it reopens
  // the project-owned database and application. Keep a hard proof bound, but do
  // not turn the recorded startup duration into a 90-second acceptance rule.
  const startupDeadline = Date.now() + startupTimeoutMs;
  const port = await unusedLoopbackPort();
  const environment = installedProjectEnvironment(
    project.projectPath,
    repositoryRoot,
    executableGuard,
    measurement,
  );
  const checkoutDenial = denyCheckout
    ? await assertCheckoutReadDenied({
        environment,
        repositoryRoot,
        projectPath: project.projectPath,
      })
    : null;
  const command = denyCheckout
    ? checkoutDeniedInvocation(
        repositoryRoot,
        project.localBin,
        ["start", "--port", String(port)],
        true,
      )
    : frozen({ command: project.localBin, args: frozen(["start", "--port", String(port)]) });
  const startedAtMs = performance.now();
  const child = spawn(command.command, command.args, {
    cwd: project.projectPath,
    env: environment,
    stdio: denyCheckout ? ["ignore", "pipe", "pipe", "pipe"] : ["ignore", "pipe", "pipe"],
  });
  let stdout = "";
  let stderr = "";
  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");
  child.stdout.on("data", (chunk) => {
    stdout += chunk;
  });
  child.stderr.on("data", (chunk) => {
    stderr += chunk;
  });
  const controlReady = waitForInstalledProjectControl({
    child,
    marker: `control: ${join(installedSocketsDirectory(project.projectPath), "control.sock")}\n`,
    output: () => stdout,
    deadline: startupDeadline,
  });
  controlReady.catch(() => {});
  let serviceProcessId;
  if (denyCheckout) {
    try {
      serviceProcessId = await bubblewrapChildProcessId(child.stdio[3]);
    } catch (error) {
      await stopProcess(child);
      await controlReady.catch(() => {});
      throw error;
    }
  }
  const running = {
    child,
    serviceProcessId,
    project,
    environment,
    browserUrl: `http://127.0.0.1:${port}/`,
    log: () => `stdout=${stdout}\nstderr=${stderr}`,
  };
  try {
    await observer?.onSpawn?.(
      frozen({
        childPid: child.pid,
        browserUrl: running.browserUrl,
        startedAtMs,
      }),
    );
  } catch (error) {
    if (serviceProcessId === undefined) await stopProcess(child);
    else await stopIsolatedProcess(child, serviceProcessId);
    throw error;
  }
  let opening;
  try {
    await controlReady;
    await observer?.onControlReady?.(frozen({ completedAtMs: performance.now() }));
  } catch (error) {
    if (serviceProcessId === undefined) await stopProcess(child);
    else await stopIsolatedProcess(child, serviceProcessId);
    throw new Error(`${asError(error).message}\n${running.log()}`, { cause: error });
  }
  try {
    opening =
      openingOracle === undefined
        ? await inspectInstalledProjectService(running, 0, startupDeadline)
        : await openingOracle(running, startupDeadline);
  } catch (error) {
    if (serviceProcessId === undefined) await stopProcess(child);
    else await stopIsolatedProcess(child, serviceProcessId);
    throw error;
  }
  return frozen({
    ...running,
    checkoutDenial,
    opening,
  });
}

/** Execute the exact project-local CLI with the checkout hidden by the installed proof sandbox. */
export async function runCheckoutDeniedInstalledProjectCommand({
  project,
  repositoryRoot,
  args,
  environment,
  timeout = 180_000,
}) {
  const selectedEnvironment =
    environment ?? installedProjectEnvironment(project.projectPath, repositoryRoot);
  const checkoutDenial = await assertCheckoutReadDenied({
    environment: selectedEnvironment,
    repositoryRoot,
    projectPath: project.projectPath,
  });
  const invocation = checkoutDeniedInvocation(repositoryRoot, project.localBin, args);
  const result = await runFile(invocation.command, invocation.args, {
    cwd: project.projectPath,
    env: selectedEnvironment,
    timeout,
  });
  return frozen({ ...result, checkoutDenial });
}

export async function stopInstalledProjectService(running) {
  if (running.serviceProcessId === undefined) await stopProcess(running.child);
  else await stopIsolatedProcess(running.child, running.serviceProcessId);
}

function sameServedProject(left, right) {
  return (
    JSON.stringify(left.head) === JSON.stringify(right.head) &&
    left.publicationRef === right.publicationRef &&
    left.versionId === right.versionId
  );
}

function samePublishedBytes(left, right) {
  return (
    left.publicationRef === right.publicationRef &&
    left.versionId === right.versionId &&
    left.revisionDigest === right.revisionDigest &&
    left.stylesheetDigest === right.stylesheetDigest &&
    left.revisionBytes.equals(right.revisionBytes) &&
    left.moduleBytes.equals(right.moduleBytes) &&
    left.stylesheetBytes.equals(right.stylesheetBytes)
  );
}

async function proveCompilerInputEpochControls({ running, project, accepted, published }) {
  const entry = await resolvedInstalledSolidEntry(
    project.projectPath,
    "@solidjs/router",
    project.projectPath,
  );
  const entryBytes = await readFile(entry);
  const stylePath = join(project.projectPath, "src", "app.css");
  const styleBytes = await readFile(stylePath);
  const servedBefore = await servedEcosystemModule(project, running.browserUrl, published);
  try {
    await writeFile(
      entry,
      Buffer.concat([entryBytes, Buffer.from("\nglobalThis.__karstT7DependencyTamper = true;\n")]),
    );
    await writeFile(
      stylePath,
      `${styleBytes.toString("utf8")}\nmain { outline-width: 0; }\n`,
      "utf8",
    );
    const inspection = await inspectInstalledProjectService(running, accepted.head.seq + 1);
    const observed = await fetchPublishedProject(running.browserUrl);
    const servedAfter = await servedEcosystemModule(project, running.browserUrl, observed);
    // Files under `node_modules` are trusted, so a restart does not re-verify
    // them; the edit only must not have changed what the running service retained.
    await stopInstalledProjectService(running);
    const [before, after] = await readInstalledPublications(project.projectPath, [
      accepted,
      inspection.receipt,
    ]);
    const retainedBefore = assertEcosystemPublicationBytes({
      receipt: before.receipt,
      files: before.material.files,
      ...servedBefore,
    });
    const retainedAfter = assertEcosystemPublicationBytes({
      receipt: after.receipt,
      files: after.material.files,
      ...servedAfter,
    });
    if (JSON.stringify(retainedAfter) !== JSON.stringify(retainedBefore)) {
      throw new TypeError("same-epoch edit changed the acquired, published, or served ecosystem");
    }
    return frozen({
      accepted: inspection.receipt,
      published: observed,
      receipt: frozen({
        input: normalize(relative(project.projectPath, entry)),
        sameEpoch: frozen({
          acceptedHead: inspection.receipt.head,
          publicationRef: inspection.receipt.publicationRef,
          retainedEcosystem: retainedAfter,
        }),
      }),
    });
  } finally {
    await stopInstalledProjectService(running);
    await writeFile(entry, entryBytes);
  }
}

async function expectInstalledStartupRefusal({
  project,
  repositoryRoot,
  executableGuard,
  subject,
}) {
  const environment = installedProjectEnvironment(
    project.projectPath,
    repositoryRoot,
    executableGuard,
  );
  const checkoutDenial = await assertCheckoutReadDenied({
    environment,
    repositoryRoot,
    projectPath: project.projectPath,
  });
  const port = await unusedLoopbackPort();
  const command = checkoutDeniedInvocation(
    repositoryRoot,
    project.localBin,
    ["start", "--port", String(port)],
    true,
  );
  const child = spawn(command.command, command.args, {
    cwd: project.projectPath,
    env: environment,
    stdio: ["ignore", "pipe", "pipe", "pipe"],
  });
  let stdout = "";
  let stderr = "";
  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");
  child.stdout.on("data", (chunk) => {
    stdout += chunk;
  });
  child.stderr.on("data", (chunk) => {
    stderr += chunk;
  });
  let serviceProcessId;
  try {
    serviceProcessId = await bubblewrapChildProcessId(child.stdio[3]);
  } catch (error) {
    await stopProcess(child);
    throw error;
  }
  const exit = new Promise((resolveExit) =>
    child.once("exit", (code, signal) => resolveExit({ code, signal })),
  );
  let timeoutId;
  const timeout = new Promise((resolveTimeout) => {
    // A correct refusal takes 9-16s on a moderately loaded host; 90s keeps shared-machine load
    // from reading as acceptance, while a service that keeps serving still times out.
    timeoutId = setTimeout(resolveTimeout, 90_000, "timeout");
  });
  const outcome = await Promise.race([exit, timeout]);
  clearTimeout(timeoutId);
  if (outcome === "timeout") {
    await stopIsolatedProcess(child, serviceProcessId);
    throw new TypeError(`${subject} did not refuse service startup`);
  }
  const output = `${stdout}\n${stderr}`;
  if (outcome.code === 0 || !/KST_[A-Z0-9_]+/u.test(output)) {
    throw new TypeError(`${subject} startup did not fail with a coded diagnostic: ${output}`);
  }
  return frozen({
    checkoutDenial,
    code: outcome.code,
    signal: outcome.signal,
    diagnostic: /KST_[A-Z0-9_]+[^\n]*/u.exec(output)?.[0],
  });
}

async function proveFrozenAssetStartupRefusal({ project, repositoryRoot, executableGuard }) {
  const asset = project.installedLayout.runtimeAssets.find(
    (path) => path === "frozen/client-library.json",
  );
  if (asset === undefined)
    throw new TypeError("installed release has no packaged frozen client library to tamper");
  const path = join(project.karstPackageRoot, asset);
  const bytes = await readFile(path);
  try {
    await writeFile(path, Buffer.concat([bytes, Buffer.from("\n")]), "utf8");
    const refusal = await expectInstalledStartupRefusal({
      project,
      repositoryRoot,
      executableGuard,
      subject: "corrupt packaged frozen asset",
    });
    return frozen({ asset, ...refusal });
  } finally {
    await writeFile(path, bytes);
  }
}

/**
 * The accepted publication's server artifact carries the proof's `.ts` server module, exporting
 * `greeting`, and its `.ts` helper, and carries `src/schema.ts` exactly when the proof has a
 * database. Canonical files are `server-piece` files the artifact names as `{"$piece": id}`, listed
 * in `{"$chunks"}` runs.
 */
export function assertPublishedServerModule(publication, database) {
  const files = publication.material.files;
  const encoded = files.find((file) => file.role === "server-artifact");
  const piece = (id) =>
    JSON.parse(files.find((file) => file.role === "server-piece" && file.digest === id).content);
  // A whole-project list is `{"$chunks":[id,…]}`: each chunk piece holds a JSON array of elements.
  const list = (value) => value.$chunks.flatMap((id) => piece(id));
  let exports;
  let paths;
  try {
    const project = JSON.parse(Buffer.from(encoded.content, encoded.encoding).toString("utf8"))
      .artifact.canonicalProject;
    exports = list(project.exports);
    paths = list(project.files).map(({ $piece }) => piece($piece).path);
  } catch (error) {
    throw new TypeError("published server artifact has no canonical project", { cause: error });
  }
  if (
    !exports.some(
      (entry) => entry.modulePath === PROOF_SERVER_MODULE && entry.name === "greeting",
    ) ||
    !paths.includes("src/standalone-helper.ts")
  ) {
    throw new TypeError("published server artifact does not carry the .ts callable module");
  }
  const schema = paths.includes("src/schema.ts");
  if (publication.receipt.sourceOnly.schema !== schema || schema !== (database === "pglite")) {
    throw new TypeError(`installed ${database} proof published the wrong .ts schema`);
  }
  return frozen({ callable: "greeting", paths: frozen(paths.sort()) });
}

async function proveInstalledProjectService({
  project,
  repositoryRoot,
  registry,
  registryUrl,
  release,
  packed,
  installedProjectProof,
  onStage,
}) {
  const stage = (name, work) =>
    runProofStage(onStage, `${project.manager}:installed-project:${name}`, work);
  const sourcePath = join(project.projectPath, "src", "app.tsx");
  const proofFixture = installedProjectProofFixture(installedProjectProof);
  // The proof's entry renders no Router, so the starter's file pages go.
  const configurationPath = join(project.projectPath, "karst.config.json");
  const configuration = JSON.parse(await readFile(configurationPath, "utf8"));
  delete configuration.routing;
  // The database proof's server module uses `drizzle`, a Postgres feature.
  if (proofFixture.database === "pglite") configuration.data.database.kind = "pglite";
  await writeFile(configurationPath, `${JSON.stringify(configuration, null, 2)}\n`, "utf8");
  await rm(join(project.projectPath, "src", "router.ts"));
  await rm(join(project.projectPath, "src", "routes"), { recursive: true });
  for (const file of proofFixture.sources) {
    await writeFile(join(project.projectPath, file.path), file.source, "utf8");
  }
  const openingSource = sourceOnlyProjectSource("T7 source-only bootstrap");
  await writeFile(sourcePath, openingSource, "utf8");
  const watchmanGuard = await createUnavailableWatchmanGuard(project.projectPath);
  const composition = frozen({
    karstVersion: project.karstVersion,
    commit: release.metadata.commit,
    archiveIntegrity: packed.integrity,
    installedAuthorityIdentity: project.installedAuthorityIdentity,
  });
  const openingStarted = Date.now();
  const running = await stage("opening", () =>
    startInstalledProjectService({ project, repositoryRoot, executableGuard: watchmanGuard }),
  );
  const openingDurationMs = Date.now() - openingStarted;
  let openingWorker;
  try {
    openingWorker =
      proofFixture.database === "pglite"
        ? await installedPgliteWorker(project.projectPath)
        : undefined;
    let databaseDraft;
    const retainedProofSources = new Map(
      proofFixture.sources.map((file) => [file.path, file.source]),
    );
    // One native edit proves both source succession and installed ecosystem publication.
    const acceptedSource = foreignEcosystemProjectSource();
    await writeFile(sourcePath, acceptedSource, "utf8");
    const accepted = await stage("ecosystem-successor", () =>
      inspectInstalledProjectService(running, running.opening.receipt.head.seq + 1),
    );
    // The harness reads the control socket; the installed CLI's `inspect` must show the same.
    const cliInspection = await runFile(project.localBin, ["inspect"], {
      cwd: project.projectPath,
      env: running.environment,
      timeout: 90_000,
    });
    if (cliInspection.code !== 0) {
      throw commandFailure(project.localBin, ["inspect"], cliInspection);
    }
    assertInspectionShowsReceipt(cliInspection.stdout, accepted.receipt);
    const initialNativeEdit = assertInstalledNativeEditTransition({
      opening: running.opening.receipt,
      successor: accepted.receipt,
      composition,
      watchmanGuard: await assertUnusedWatchmanGuard(watchmanGuard),
    });
    const published = await fetchPublishedProject(running.browserUrl);
    for (const file of proofFixture.sources) {
      if (
        !Buffer.from(await readFile(join(project.projectPath, file.path))).equals(
          Buffer.from(file.source),
        )
      ) {
        throw new TypeError(`accepted installed-proof source was not retained: ${file.path}`);
      }
    }
    if (!Buffer.from(await readFile(sourcePath)).equals(Buffer.from(acceptedSource))) {
      throw new TypeError("saved source bytes differ from the accepted source revision");
    }
    if (
      accepted.receipt.publicationRef !== published.publicationRef ||
      accepted.receipt.versionId !== published.versionId
    ) {
      throw new TypeError("inspection and browser publication identities differ");
    }
    const servedEcosystem = await servedEcosystemModule(project, running.browserUrl, published);
    // A server function with no collection: its call records on the project database it starts.
    if (
      proofFixture.database === "absent" &&
      (await invokeInstalledServer(
        project.projectPath,
        accepted.receipt,
        PROOF_SERVER_MODULE,
        "greeting",
        // A one-parameter function takes the whole payload.
        "installed greeting",
      )) !== "installed greeting"
    ) {
      throw new TypeError("installed no-database server function returned the wrong value");
    }
    let serverStep;
    let beforeStyle = accepted.receipt;
    if (proofFixture.database === "pglite") {
      const source = databaseServerSource(false, "installed server revision");
      serverStep = await stage("server-successor", () =>
        advanceInstalledDatabaseRevision(running, accepted.receipt, "server", [
          { path: PROOF_SERVER_MODULE, source },
        ]),
      );
      retainedProofSources.set(PROOF_SERVER_MODULE, source);
      if (
        (await invokeInstalledServer(
          project.projectPath,
          serverStep.accepted,
          PROOF_SERVER_MODULE,
          "installedServerRevision",
          {},
        )) !== "installed server revision"
      ) {
        throw new TypeError("installed database server revision returned the wrong value");
      }
      beforeStyle = serverStep.accepted;
    }
    const styleSource = projectStyleSource();
    const styleStarted = Date.now();
    await writeFile(join(project.projectPath, "src", "app.css"), styleSource, "utf8");
    const styled = await stage("style-successor", () =>
      inspectInstalledProjectService(running, beforeStyle.head.seq + 1),
    );
    const styleDurationMs = Date.now() - styleStarted;
    const styledPublished = await fetchPublishedProject(running.browserUrl);
    if (
      styled.receipt.publicationRef !== styledPublished.publicationRef ||
      styled.receipt.versionId !== styledPublished.versionId ||
      !/color:\s*(?:red|#f00)/u.test(styledPublished.stylesheetBytes.toString("utf8"))
    ) {
      throw new TypeError("CSS revision is not the active served publication");
    }
    let restartBasis = styled.receipt;
    let restartPublished = styledPublished;
    if (proofFixture.database === "pglite") {
      const openingStep = frozen({
        name: "opening",
        durationMs: openingDurationMs,
        accepted: running.opening.receipt,
        worker: openingWorker,
      });
      const styledStep = frozen({
        name: "style",
        durationMs: styleDurationMs,
        accepted: styled.receipt,
        worker: await installedPgliteWorker(project.projectPath),
      });
      const additiveSchema = typescriptSchemaSource(true);
      const additiveServer = databaseServerSource(true, "installed additive revision");
      const additive = await stage("database-additive", () =>
        advanceInstalledDatabaseRevision(running, styled.receipt, "additive", [
          { path: "src/schema.ts", source: additiveSchema },
          { path: PROOF_SERVER_MODULE, source: additiveServer },
        ]),
      );
      const oldId = "00000000-0000-8000-8000-000000000011";
      const newerId = "00000000-0000-8000-8000-000000000012";
      await invokeInstalledServer(
        project.projectPath,
        additive.accepted,
        PROOF_SERVER_MODULE,
        "insertTodo",
        {
          id: oldId,
          title: "seeded before removal",
          note: "preserved",
        },
      );

      const removalSchema = typescriptSchemaSource(false);
      const removalServer = databaseServerSource(false, "installed removal revision");
      const removal = await stage("database-removal", () =>
        advanceInstalledDatabaseRevision(running, additive.accepted, "removal", [
          { path: "src/schema.ts", source: removalSchema },
          { path: PROOF_SERVER_MODULE, source: removalServer },
        ]),
      );
      await invokeInstalledServer(
        project.projectPath,
        removal.accepted,
        PROOF_SERVER_MODULE,
        "insertTodo",
        {
          id: newerId,
          title: "written by removal revision",
        },
      );
      await invokeInstalledServer(
        project.projectPath,
        removal.accepted,
        PROOF_SERVER_MODULE,
        "updateTodo",
        {
          id: oldId,
          title: "updated while removed",
        },
      );

      const reverted = await stage("database-revert", () =>
        advanceInstalledDatabaseRevision(running, removal.accepted, "revert", [
          { path: "src/schema.ts", source: additiveSchema },
          { path: PROOF_SERVER_MODULE, source: additiveServer },
        ]),
      );
      const restoredRows = await invokeInstalledServer(
        project.projectPath,
        reverted.accepted,
        PROOF_SERVER_MODULE,
        "listTodos",
        {},
      );
      if (
        !Array.isArray(restoredRows) ||
        restoredRows.length !== 2 ||
        restoredRows[0]?.id !== oldId ||
        restoredRows[0]?.note !== "preserved" ||
        restoredRows[1]?.id !== newerId ||
        restoredRows[1]?.note !== null
      ) {
        throw new TypeError(
          `installed pre-cleanup revert did not restore retained note values: ${JSON.stringify(restoredRows)}`,
        );
      }
      await invokeInstalledServer(
        project.projectPath,
        reverted.accepted,
        PROOF_SERVER_MODULE,
        "updateTodoNote",
        {
          id: newerId,
          note: "written after revert",
        },
      );
      const beforeCleanupRows = await invokeInstalledServer(
        project.projectPath,
        reverted.accepted,
        PROOF_SERVER_MODULE,
        "listTodos",
        {},
      );

      const freshRemoval = await stage("database-fresh-removal", () =>
        advanceInstalledDatabaseRevision(running, reverted.accepted, "fresh-removal", [
          { path: "src/schema.ts", source: removalSchema },
          { path: PROOF_SERVER_MODULE, source: removalServer },
        ]),
      );
      retainedProofSources.set("src/schema.ts", removalSchema);
      retainedProofSources.set(PROOF_SERVER_MODULE, removalServer);
      const listedPlans = await runFile(project.localBin, ["db", "cleanup"], {
        cwd: project.projectPath,
        env: running.environment,
        timeout: 90_000,
      });
      const pendingPlan = /^plan: (\S+) entity=\S+ scope=columns columns=note$/mu.exec(
        listedPlans.stdout,
      );
      if (listedPlans.code !== 0 || pendingPlan === null) {
        throw commandFailure(project.localBin, ["db", "cleanup"], listedPlans);
      }
      const cleanupStarted = Date.now();
      const cleanup = await stage("database-cleanup", () =>
        requestInstalledDatabaseCleanup(running, freshRemoval.accepted, pendingPlan[1]),
      );
      const cleanupStep = frozen({
        name: "cleanup",
        durationMs: Date.now() - cleanupStarted,
        accepted: freshRemoval.accepted,
        worker: await installedPgliteWorker(project.projectPath),
      });
      await stage("database-post-cleanup-write", () =>
        invokeInstalledServer(
          project.projectPath,
          freshRemoval.accepted,
          PROOF_SERVER_MODULE,
          "updateTodo",
          {
            id: newerId,
            title: "updated after cleanup",
          },
        ),
      );
      const afterCleanupRows = await invokeInstalledServer(
        project.projectPath,
        freshRemoval.accepted,
        PROOF_SERVER_MODULE,
        "listTodos",
        {},
      );
      await waitForInstalledStatus(running, "installed MCP attachment release", (status) =>
        status.agent.kind === "none" &&
        status.bindingPhase === "synced" &&
        status.bindingMode === "filesystem-writer"
          ? status
          : undefined,
      );

      // After cleanup a redeclared field is an ordinary new one: it comes back empty.
      const redeclareStarted = Date.now();
      const redeclared = await stage("database-post-cleanup-redeclare", () =>
        advanceInstalledDatabaseRevision(running, freshRemoval.accepted, "post-cleanup-redeclare", [
          { path: "src/schema.ts", source: additiveSchema },
          { path: PROOF_SERVER_MODULE, source: additiveServer },
        ]),
      );
      const redeclaredRows = await invokeInstalledServer(
        project.projectPath,
        redeclared.accepted,
        PROOF_SERVER_MODULE,
        "listTodos",
        {},
      );
      const recoveredRemoval = await advanceInstalledRevision(
        running,
        redeclared.accepted,
        "post-cleanup removal",
        [
          { path: "src/schema.ts", source: removalSchema },
          { path: PROOF_SERVER_MODULE, source: removalServer },
        ],
      );
      if (recoveredRemoval.versionId !== freshRemoval.accepted.versionId) {
        throw new TypeError("restoring the installed removal source did not serve its version");
      }
      const redeclareStep = frozen({
        name: "post-cleanup-redeclare",
        durationMs: Date.now() - redeclareStarted,
        accepted: recoveredRemoval,
        worker: await installedPgliteWorker(project.projectPath),
      });
      restartBasis = recoveredRemoval;
      restartPublished = await fetchPublishedProject(running.browserUrl);
      databaseDraft = frozen({
        steps: frozen([
          openingStep,
          serverStep,
          styledStep,
          additive,
          removal,
          reverted,
          freshRemoval,
          cleanupStep,
          redeclareStep,
        ]),
        beforeCleanupRows,
        afterCleanupRows,
        cleanup,
        postCleanupRedeclareRows: redeclaredRows,
      });
    }
    await stopInstalledProjectService(running);
    const [acceptedPublication, styledPublication] = await readInstalledPublications(
      project.projectPath,
      [accepted.receipt, styled.receipt],
    );
    const serverModule = assertPublishedServerModule(acceptedPublication, proofFixture.database);
    const ecosystem = assertEcosystemPublicationBytes({
      receipt: acceptedPublication.receipt,
      files: acceptedPublication.material.files,
      ...servedEcosystem,
    });
    const stylesheet = assertStylesheetPublicationBytes({
      receipt: styledPublication.receipt,
      files: styledPublication.material.files,
      servedBytes: styledPublished.stylesheetBytes,
    });
    const registryStorageBefore = await storageIdentity(registry.storage);
    const restartedRegistryUrl = assertLoopbackRegistry(await registry.restart());
    const registryStorageAfter = await storageIdentity(registry.storage);
    if (restartedRegistryUrl !== registryUrl || registryStorageAfter !== registryStorageBefore) {
      throw new TypeError("checkout-denied restart changed the registry URL or storage identity");
    }

    let denied;
    let pinned;
    let pinnedPublished;
    let tamper;
    try {
      const restartStarted = Date.now();
      denied = await stage("checkout-denied-restart", () =>
        startInstalledProjectService({
          project,
          repositoryRoot,
          denyCheckout: true,
          executableGuard: watchmanGuard,
        }),
      );
      const restartDurationMs = Date.now() - restartStarted;
      if (!sameServedProject(denied.opening.receipt, restartBasis)) {
        throw new TypeError(
          "checkout-denied restart did not recover the last good accepted publication",
        );
      }
      const recoveredPublished = await fetchPublishedProject(denied.browserUrl);
      if (!samePublishedBytes(recoveredPublished, restartPublished)) {
        throw new TypeError("checkout-denied restart did not recover the last good served bytes");
      }

      if (databaseDraft !== undefined) {
        const afterRestartRows = await invokeInstalledServer(
          project.projectPath,
          denied.opening.receipt,
          PROOF_SERVER_MODULE,
          "listTodos",
          {},
        );
        databaseDraft = assertInstalledDatabaseJourney({
          ...databaseDraft,
          steps: [
            ...databaseDraft.steps,
            frozen({
              name: "restart",
              durationMs: restartDurationMs,
              accepted: denied.opening.receipt,
              worker: await installedPgliteWorker(project.projectPath),
            }),
          ],
          afterRestartRows,
        });
      }

      const pinnedSource = foreignEcosystemProjectSource(8);
      await writeFile(sourcePath, pinnedSource, "utf8");
      const pinnedInspection = await inspectInstalledProjectService(
        denied,
        denied.opening.receipt.head.seq + 1,
      );
      const restartedNativeEdit = assertInstalledNativeEditTransition({
        opening: denied.opening.receipt,
        successor: pinnedInspection.receipt,
        composition,
        watchmanGuard: await assertUnusedWatchmanGuard(watchmanGuard),
      });
      pinnedPublished = await fetchPublishedProject(denied.browserUrl);
      if (
        pinnedInspection.receipt.publicationRef !== pinnedPublished.publicationRef ||
        pinnedInspection.receipt.versionId !== pinnedPublished.versionId
      ) {
        throw new TypeError(
          "post-restart ecosystem operation did not become the served publication",
        );
      }
      pinned = frozen({
        ...pinnedInspection.receipt,
        sourceDigest: sha256(Buffer.from(pinnedSource)),
        nativeEdit: restartedNativeEdit,
      });
      const epochControls = await proveCompilerInputEpochControls({
        running: denied,
        project,
        accepted: pinnedInspection.receipt,
        published: pinnedPublished,
      });
      pinnedPublished = epochControls.published;
      pinned = frozen({
        ...epochControls.accepted,
        sourceDigest: sha256(Buffer.from(pinnedSource)),
        nativeEdit: restartedNativeEdit,
      });
      tamper = epochControls.receipt;
    } finally {
      if (denied !== undefined) await stopInstalledProjectService(denied);
    }
    if (pinned === undefined || pinnedPublished === undefined || tamper === undefined) {
      throw new TypeError("checkout-denied tamper proof did not complete");
    }

    const frozenAsset = await proveFrozenAssetStartupRefusal({
      project,
      repositoryRoot,
      executableGuard: watchmanGuard,
    });
    const restored = await startInstalledProjectService({
      project,
      repositoryRoot,
      denyCheckout: true,
      executableGuard: watchmanGuard,
    });
    try {
      if (
        !sameServedProject(restored.opening.receipt, pinned) ||
        !samePublishedBytes(await fetchPublishedProject(restored.browserUrl), pinnedPublished)
      ) {
        throw new TypeError(
          "restored frozen asset did not recover the unchanged last good publication",
        );
      }
      for (const file of proofFixture.sources) {
        const path = join(project.projectPath, file.path);
        if (
          !Buffer.from(await readFile(path)).equals(
            Buffer.from(retainedProofSources.get(file.path)),
          )
        ) {
          throw new TypeError(`restart changed retained .ts source bytes: ${path}`);
        }
      }
    } finally {
      await stopInstalledProjectService(restored);
    }
    return frozen({
      opening: running.opening.receipt,
      accepted: accepted.receipt,
      nativeEdit: initialNativeEdit,
      sourceDigest: sha256(Buffer.from(acceptedSource)),
      mixedModules: frozen({
        proof: proofFixture.kind,
        database: proofFixture.database,
        paths: frozen(proofFixture.sources.map((file) => file.path)),
        sourceDigests: frozen(
          Object.fromEntries(
            proofFixture.sources.map((file) => [file.path, sha256(Buffer.from(file.source))]),
          ),
        ),
        publishedServerArtifact: serverModule,
      }),
      publicationRef: published.publicationRef,
      versionId: published.versionId,
      revisionDigest: published.revisionDigest,
      moduleDigest: sha256(published.moduleBytes),
      stylesheetDigest: published.stylesheetDigest,
      foreign: frozen({
        accepted: accepted.receipt,
        sourceDigest: sha256(Buffer.from(acceptedSource)),
        publicationRef: published.publicationRef,
        versionId: published.versionId,
        revisionDigest: published.revisionDigest,
        moduleDigest: sha256(published.moduleBytes),
        ecosystem,
      }),
      style: frozen({
        accepted: styled.receipt,
        sourceDigest: sha256(Buffer.from(styleSource)),
        publicationRef: styledPublished.publicationRef,
        versionId: styledPublished.versionId,
        stylesheet,
      }),
      ...(databaseDraft === undefined ? {} : { databaseJourney: databaseDraft }),
      checkoutDeniedRestart: frozen({
        registryUrl: restartedRegistryUrl,
        registryStorageIdentity: registryStorageAfter,
        checkoutDenial: denied.checkoutDenial,
        recovered: denied.opening.receipt,
        pinned,
      }),
      externalWatchman: await assertUnusedWatchmanGuard(watchmanGuard),
      dependencyControls: frozen({ epoch: tamper, frozenAsset }),
    });
  } finally {
    await stopInstalledProjectService(running);
  }
}

export async function proveCreateInstallLane({
  manager,
  release,
  metadata,
  registry,
  registryUrl,
  proofRoot,
  repositoryRoot,
  packed,
  policy,
  resolution,
  installedProjectProof = DEFAULT_INSTALLED_PROJECT_PROOF,
  measureInstalledProject,
  onStage,
}) {
  const installed = await runProofStage(onStage, `${manager}:package-and-install`, async () => {
    const laneRoot = await mkdtemp(join(proofRoot, `${manager}-lane-`));
    const bootstrapNpmrc = join(laneRoot, "bootstrap.npmrc");
    await writeBootstrapNpmrc(bootstrapNpmrc, registryUrl);
    const cacheDirectory = join(laneRoot, "cache");
    await mkdir(cacheDirectory);
    const projectDirectory = "project";
    const command = bootstrapCommand({
      manager,
      version: release.manifest.version,
      projectDirectory,
      policy,
    });
    const environment = isolatedManagerEnvironment({
      manager,
      npmrc: bootstrapNpmrc,
      cacheDirectory,
      registryUrl,
      resolution,
    });
    const result = await requireBootstrapCommand(command, { cwd: laneRoot, env: environment });
    const projectPath = join(laneRoot, projectDirectory);
    const initialProject = await inspectCreatedProject({
      manager,
      projectPath,
      release,
      metadata,
      repositoryRoot,
      packed,
      registryUrl,
    });
    const frozenReinstall = await proveFrozenCreatedProjectReinstall({
      manager,
      project: initialProject,
      registry,
      registryUrl,
      release,
      metadata,
      repositoryRoot,
      packed,
      cacheDirectory,
    });
    const nativeBuild = await proveNativeProjectBuild({
      project: frozenReinstall.project,
      repositoryRoot,
    });
    const managerRuntime = await provisionInstalledManagerRuntime({
      project: frozenReinstall.project,
      manager,
      registryUrl,
    });
    const nativeAuthority = await proveInstalledNativeAuthority({
      project: frozenReinstall.project,
      release,
    });
    return {
      laneRoot,
      cacheDirectory,
      command,
      result,
      projectPath,
      frozenReinstall,
      nativeBuild,
      managerRuntime,
      nativeAuthority,
    };
  });
  const {
    laneRoot,
    cacheDirectory,
    command,
    result,
    projectPath,
    frozenReinstall,
    nativeBuild,
    managerRuntime,
    nativeAuthority,
  } = installed;
  const measurement =
    measureInstalledProject === undefined
      ? undefined
      : await runProofStage(onStage, `${manager}:installed-project:measurement`, () =>
          measureInstalledProject(
            frozen({
              manager,
              project: frozenReinstall.project,
              release,
              packed,
              registryUrl,
            }),
          ),
        );
  const projectService = await proveInstalledProjectService({
    project: frozenReinstall.project,
    repositoryRoot,
    registry,
    registryUrl,
    release,
    packed,
    installedProjectProof,
    onStage,
  });
  return frozen({
    manager,
    laneRoot,
    projectPath,
    bootstrap: command,
    bootstrapExitCode: result.code,
    frozenReinstall: frozen({
      command: frozenReinstall.command,
      code: frozenReinstall.code,
      registryUrl: frozenReinstall.registryUrl,
      lockDigest: frozenReinstall.lockDigest,
      installedAuthorityIdentity: frozenReinstall.installedAuthorityIdentity,
      registryStorageIdentity: frozenReinstall.registryStorageIdentity,
    }),
    nativeBuild,
    managerRuntime,
    nativeAuthority,
    ...(measurement === undefined ? {} : { measurement }),
    projectService,
    project: frozenReinstall.project,
    cacheDirectory,
  });
}

export async function proveCreateInstall({
  registry,
  proofRoot,
  release,
  packed,
  repositoryRoot = release.repository,
  managers = ["pnpm"],
  installedProjectProof = DEFAULT_INSTALLED_PROJECT_PROOF,
  measureInstalledProject,
  onStage,
}) {
  installedProjectProofFixture(installedProjectProof);
  const registryUrl = assertLoopbackRegistry(registry.registryUrl);
  const metadata = release.metadata;
  const installedPackages = await installedPackageNames(release);
  const bootstrapPolicy = lifecyclePolicy(metadata, "bootstrap", installedPackages);
  const generatedPolicy = lifecyclePolicy(metadata, "generatedProject", installedPackages);
  const fixture = await publishFixturePackages({ registryUrl, proofRoot, release });
  await assertSynthesizedLatest(
    registryUrl,
    release.manifest.version,
    join(proofRoot, "registry-client.npmrc"),
  );
  // Every package this proof published after the build: the release and both fixtures (npm).
  const exempt = [
    { name: "karst", version: release.manifest.version },
    { name: "karst", version: fixture.bootstrapVersion },
    { name: fixture.name, version: fixture.version },
  ];
  const resolutions = new Map();
  for (const manager of managers)
    resolutions.set(
      manager,
      await releaseCutoffEnvironment({ manager, metadata, registryUrl, exempt }),
    );
  const bootstrapPositive = [];
  const adversarialBootstrap = [];
  for (const manager of managers) {
    const resolution = resolutions.get(manager);
    bootstrapPositive.push(
      await proveBootstrapScriptPositive({
        manager,
        root: proofRoot,
        registryUrl,
        policy: bootstrapPolicy,
        fixture,
        cacheDirectory: join(proofRoot, `${manager}-bootstrap-positive-cache`),
        resolution,
      }),
    );
    adversarialBootstrap.push(
      await proveBootstrapScriptAdversarial({
        manager,
        root: proofRoot,
        registryUrl,
        policy: bootstrapPolicy,
        fixture,
        cacheDirectory: join(proofRoot, `${manager}-bootstrap-cache`),
        resolution,
      }),
    );
  }
  const lanes = [];
  for (const manager of managers) {
    const resolution = resolutions.get(manager);
    const lane = await proveCreateInstallLane({
      manager,
      release,
      metadata,
      registry,
      registryUrl,
      proofRoot,
      repositoryRoot,
      packed,
      policy: bootstrapPolicy,
      resolution,
      installedProjectProof,
      measureInstalledProject,
      onStage,
    });
    const positive = await provePositiveProjectInstalls({
      manager,
      sourceProject: lane.projectPath,
      laneRoot: lane.laneRoot,
      fixture,
      registryUrl,
      resolution,
    });
    const adversarial = await proveAdversarialProjectInstalls({
      manager,
      sourceProject: lane.projectPath,
      laneRoot: lane.laneRoot,
      fixture,
      registryUrl,
      cacheDirectory: lane.cacheDirectory,
      resolution,
    });
    lanes.push(frozen({ ...lane, positive, adversarial }));
  }
  return frozen({
    schema: "karst.standalone-create-install-proof.v1",
    version: release.manifest.version,
    registryUrl,
    policies: frozen({ bootstrap: bootstrapPolicy, generatedProject: generatedPolicy }),
    fixture,
    bootstrapPositive: frozen(bootstrapPositive),
    bootstrapAdversarial: frozen(adversarialBootstrap),
    installedProjectProof,
    lanes: frozen(lanes),
  });
}

export async function assertSelectedToolchain() {
  const match =
    /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/u.exec(
      process.versions.node,
    );
  const major = match === null ? undefined : Number(match[1]);
  const minor = match === null ? undefined : Number(match[2]);
  if (major !== 26 && !(major === 24 && minor !== undefined && minor >= 15)) {
    throw new TypeError("standalone proof requires Node >=24.15.0 <25 or 26.x");
  }
  const npmVersion = (await requireRepositoryNpm(["--version"])).stdout.trim();
  if (npmVersion.split(".")[0] !== SUPPORTED_NPM_MAJOR) {
    throw new TypeError(`standalone proof requires repository npm 12.x; found ${npmVersion}`);
  }
  const pnpmVersion = (await runRepositoryPnpm(["--version"])).stdout.trim();
  if (pnpmVersion.split(".")[0] !== SUPPORTED_PNPM_MAJOR) {
    throw new TypeError(`standalone proof requires repository pnpm 12.x; found ${pnpmVersion}`);
  }
  return frozen({ node: process.versions.node, npm: npmVersion, pnpm: pnpmVersion });
}

export async function proveStandaloneDistribution({
  repositoryRoot = DEFAULT_REPOSITORY_ROOT,
  staging,
  proofRoot,
  managers = ["pnpm"],
  installedProjectProof = DEFAULT_INSTALLED_PROJECT_PROOF,
  measureInstalledProject,
  onStage,
}) {
  installedProjectProofFixture(installedProjectProof);
  await assertSelectedToolchain();
  if (!isAbsolute(proofRoot)) throw new TypeError("proof root must be absolute");
  try {
    await lstat(proofRoot);
    throw new TypeError("proof root must not already exist");
  } catch (error) {
    if (error?.code !== "ENOENT") throw error;
  }
  const release = await assertCleanReleaseOrigin({ repositoryRoot, staging });
  const proofParent = await realpath(dirname(proofRoot));
  const repository = await realpath(repositoryRoot);
  if (proofParent === repository || proofParent.startsWith(`${repository}${sep}`)) {
    throw new TypeError("standalone proof root must be outside the selected Karst checkout");
  }
  assertReleaseDependencies(release);
  const registry = await runProofStage(onStage, "distribution:registry-start", () =>
    startLoopbackRegistry({ proofRoot }),
  );
  try {
    const packed = await runProofStage(onStage, "distribution:pack", () =>
      packStagingOnce({
        staging: release.staging,
        archiveDirectory: join(proofRoot, "archive"),
        manifest: release.manifest,
        metadata: release.metadata,
      }),
    );
    await runProofStage(onStage, "distribution:native-archive", () =>
      probeNativeArchive({
        archive: packed.archive,
        proofRoot,
        manifest: release.manifest,
        metadata: release.metadata,
        registryUrl: registry.registryUrl,
      }),
    );
    const published = await runProofStage(onStage, "distribution:publish", () =>
      publishExactArchive({ registry, proofRoot, release, packed }),
    );
    const createInstall = await runProofStage(onStage, "distribution:create-install", () =>
      proveCreateInstall({
        registry,
        proofRoot,
        release,
        packed,
        managers,
        installedProjectProof,
        measureInstalledProject,
        onStage,
      }),
    );
    return frozen({ ...published, createInstall });
  } finally {
    await registry.stop();
  }
}
