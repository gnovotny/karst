import { hashCanonicalId } from "@karst/crypto";
import type { EntityStatement } from "@karst/nf-core";

import type { VersionArtifact } from "../../src/artifact.js";
import { AUTHORED_ARGUMENT_PROJECTION_VERSION } from "../../src/residue-arguments.js";
import { linkedServerOperationArtifact, nfArtifact } from "./nf.js";
import { nativeModuleFields, nativeModuleProjection } from "./native-module.js";
import { TEST_EMITTER_ABI } from "./test-emitter-abi.js";
import { uiPieceArtifact } from "./ui-artifact.js";

/**
 * The builders behind `accepted-artifacts-admitted.json` (see `accepted-artifacts-corpus.test.ts`,
 * which owns the list of admission stages). Each accepted case names the stages it reaches.
 */
export interface AcceptedCorpusBuild {
  readonly name: string;
  readonly stages: readonly string[];
  readonly artifact: VersionArtifact;
}

/** An artifact the rule must refuse, in declarative form: `residue` and `routes` are plain JSON. */
export interface RefusedCorpusBuild {
  readonly name: string;
  readonly reason: "legacy-residue" | "legacy-residue-handler";
  readonly artifact: Omit<VersionArtifact, "nfProto"> & { readonly nfProto: Uint8Array };
}

const TENANT = "tenant-corpus";

function base(v: string, overrides: Partial<VersionArtifact> = {}): VersionArtifact {
  return {
    v,
    tenantId: TENANT,
    emitterAbi: TEST_EMITTER_ABI,
    routes: [],
    residue: [],
    nfProto: new Uint8Array([1, 2, 3]),
    ...overrides,
  };
}

function entity(
  name: string,
  fields: EntityStatement["fields"] = { name: { type: { kind: "string" } } },
): EntityStatement {
  return { stmt: "entity", name, fields };
}

const PNG = Uint8Array.from(
  Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwADhQGAWjR9awAAAABJRU5ErkJggg==",
    "base64",
  ),
);

function asset(path: string, contentType: "image/png" | "text/css", bytes: Uint8Array) {
  return Object.freeze({
    path,
    contentType,
    bytesBase64: Buffer.from(bytes).toString("base64"),
    contentId: hashCanonicalId("b3:", bytes),
  });
}

function filePageRow(
  routeId: string,
  parentId: string | null,
  role: "outlet" | "page" | "layout",
  file: string,
  path: string,
  fullPath: string,
  config = false,
) {
  return { routeId, parentId, role, file, path, fullPath, config };
}

function httpEntry(method: "GET" | "POST", module: string) {
  return {
    entryId: `hte1_b3:${method.toLowerCase()}`,
    method,
    path: "/api/users/:id",
    file: "app/routes/api/users/[id].ts",
    export: method,
    binding: {
      executor: "esm" as const,
      module,
      export: method,
      version: "v1",
      envelope: {
        name: method,
        effects: [{ kind: "reads" as const, subject: "db.*", tier: "exact" as const }],
      },
      capabilityImports: [],
    },
  };
}

/** The accepted cases, in a fixed order. Every artifact here passes admission today. */
export async function acceptedCorpusBuilds(): Promise<readonly AcceptedCorpusBuild[]> {
  const builds: AcceptedCorpusBuild[] = [];
  const add = (name: string, stages: readonly string[], artifact: VersionArtifact) => {
    builds.push({ name, stages, artifact });
  };

  add("minimal", ["envelope-field-set", "serving-layout"], base("corpus-minimal"));

  // Near misses of the KST_LEGACY_RESIDUE_ARTIFACT_REFUSED rule: a route named for the retired kind, a module handler whose
  // module and export are spelled "residue", and an empty `residue` payload.
  add(
    "residue-near-miss",
    ["legacy-residue", "serving-layout"],
    base("corpus-residue-near-miss", {
      ...nativeModuleFields("export function residue() { return 1; }\n", ["residue"], "residue.js"),
      routes: [
        {
          path: "residue",
          handler: { kind: "module", module: "residue.js", export: "residue", id: "residue" },
          envelope: { name: "residue", effects: [] },
          ...nativeModuleProjection(),
        },
      ],
      residue: [],
    }),
  );

  add(
    "routes-args-projection",
    ["args-schema", "projection-descriptors", "serving-layout"],
    base("corpus-routes", {
      ...nativeModuleFields(
        "export function add(title) { return title; }\n",
        ["add"],
        "tasks.js",
      ),
      routes: [
        {
          path: "tasks:add",
          handler: { kind: "module", module: "tasks.js", export: "add", id: "add" },
          envelope: { name: "tasks:add", effects: [] },
          ...nativeModuleProjection(["title"]),
          argsSchema: {
            type: "object",
            properties: { title: { type: "string" }, limit: { type: "integer" } },
            required: ["title"],
          },
        },
        {
          path: "tasks:list",
          handler: { kind: "nf", partitionId: "nf", entryId: "n1", id: "n1" },
          envelope: { name: "tasks:list", effects: [] },
          params: [],
          projectionVersion: AUTHORED_ARGUMENT_PROJECTION_VERSION,
        },
      ],
    }),
  );

  add(
    "assets",
    ["assets", "serving-layout"],
    base("corpus-assets", {
      assets: [
        asset("assets/logo.png", "image/png", PNG),
        asset("assets/app.css", "text/css", new TextEncoder().encode("body{margin:0}")),
      ],
    }),
  );

  const entities = [
    entity("User", { email: { type: { kind: "string" }, unique: true } }),
    entity("Task", {
      title: { type: { kind: "string" } },
      owner: { type: { kind: "reference", entity: "User" }, optional: true },
    }),
  ];
  add(
    "entities-collections",
    [
      "server-modules",
      "server-packages",
      "server-table-entities-shape",
      "server-collection-facts-shape",
      "entities",
      "server-table-entities",
      "server-collection-facts",
      "serving-layout",
    ],
    base("corpus-entities", {
      ...nativeModuleFields("export const x = 1;\n", [], "module.js", entities),
      entities,
    }),
  );

  const linked = await nfArtifact({
    v: "corpus-linked",
    tenantId: TENANT,
    source: `export function hello() { "use server"; return 1; }`,
    serverModules: { "app/extra.js": "export const x = 1;\n" },
  });
  add(
    "module-facts",
    ["carrier", "server-modules", "server-module-facts", "server-packages", "serving-layout"],
    {
      ...linked,
      serverModuleFacts: {
        "app/extra.js": {
          imports: [],
          loadEffects: false,
          topLevelState: true,
          foreignWrites: true,
        },
      },
    },
  );

  add(
    "server-operations",
    [
      "carrier",
      "native-data-bytes",
      "operations-shape",
      "operations-decode",
      "operations-identity",
      "operations-set",
      "operations-rederive",
      "serving-layout",
    ],
    await linkedServerOperationArtifact({
      v: "corpus-operations",
      tenantId: TENANT,
      functionName: "hello",
      pins: { programId: "program:corpus", activationId: "activation:corpus" },
    }),
  );

  add("ui-artifact", ["native-data-bytes", "ui-bytes", "serving-layout"], uiPieceArtifact("corpus-ui"));

  const filePages = Object.freeze({
    revision: 1 as const,
    rootId: "route-root:b3:root",
    directory: "src/routes",
    pages: "files" as const,
    structureVersion: "frs1_b3:structure",
    routes: Object.freeze([
      filePageRow("o", null, "outlet", "virtual:file-routes", "/", "/"),
      filePageRow("u", "o", "layout", "src/routes/users.tsx", "/users", "/users"),
      filePageRow("i", "u", "page", "src/routes/users/[id].tsx", "/:id", "/users/:id", true),
    ]),
  });
  add("file-pages", ["file-pages", "serving-layout"], base("corpus-file-pages", { filePages }));

  const module = "serverModules/app/routes/api/users.js";
  add(
    "http-entries",
    ["server-modules", "http-entries", "serving-layout"],
    base("corpus-http", {
      ...nativeModuleFields(
        "export function GET() { return 1; }\nexport function POST() { return 2; }",
        ["GET", "POST"],
        module,
      ),
      httpEntries: {
        structureVersion: "hts1_b3:structure",
        entries: [httpEntry("GET", module), httpEntry("POST", module)],
      },
    }),
  );

  return builds;
}

/** The residue payloads KST_LEGACY_RESIDUE_ARTIFACT_REFUSED refuses: one per `reason`. */
export function refusedCorpusBuilds(): readonly RefusedCorpusBuild[] {
  return [
    {
      name: "legacy-residue",
      reason: "legacy-residue",
      artifact: base("corpus-legacy-residue", {
        residue: [{ module: "legacy.js", source: "export const x = 1;\n" }],
      }),
    },
    {
      name: "legacy-residue-handler",
      reason: "legacy-residue-handler",
      artifact: base("corpus-legacy-handler", {
        routes: [
          {
            path: "legacy:run",
            handler: { kind: "residue", module: "legacy.js" } as never,
            envelope: { name: "legacy:run", effects: [] },
          },
        ],
      }),
    },
  ];
}
