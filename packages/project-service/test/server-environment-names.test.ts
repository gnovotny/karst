import { describe, expect, test } from "vitest";
import {
  fileRouteInventoryV1,
  fileRouteModuleFactsV1,
  normalizeProjectModules,
  unitEnvironmentReadNamesV1,
} from "@karst/nf-transform";
import type { NfUnitV1 } from "@karst/nf-core";
import { prepareApplicationClient } from "@karst/client-compiler/session-compile";
import {
  decodeAcceptedServerArtifact,
  encodeAcceptedServerArtifact,
  issuedServerRecordOf,
} from "@karst/app-host/publication";
import { parseSecretsReplyV1 } from "@karst/helm/secrets-protocol";

import { DEFAULT_ADMISSION_CONFIGURATION_V1 } from "../../authoring/src/project-revision-codecs";
import { deriveProject } from "../../authoring/src/project-derive";
import {
  BOUNDED_SERVER_NF_PROFILE,
  buildPartitionedVersionArtifact,
} from "../../authoring/src/publish";
import { publicationEnvironmentNamesV1 } from "../src/publication-store";
import { missingEnvironmentNames } from "../src/project-secrets";
import { NO_CATALOG_RECORDS_V1 } from "@karst/nf-core";

const routing = { directory: "app/routes", pages: "explicit" } as const;

/** The server artifact publication builds for `files`, with its file-route HTTP table. */
async function serverArtifact(files: Readonly<Record<string, string>>) {
  const sources = Object.entries(files).map(([path, source]) => ({ path, source }));
  const plain = await deriveProject(sources);
  const modules = new Map(plain.files.map((file) => [file.path, file.module.nf]));
  const inventory = fileRouteInventoryV1({
    routing,
    modules: plain.files.flatMap((file) => {
      const facts = fileRouteModuleFactsV1(
        { moduleAt: (path: string) => modules.get(path) as never },
        routing,
        file.path,
        file.module.nf,
      );
      return facts === undefined ? [] : [facts];
    }),
    reservedHostPath: () => undefined,
  });
  const project = await deriveProject(sources, {
    artifactPins: { programId: "program:env", activationId: "activation:env" },
    routing,
    httpRoots: inventory.http.entries.map((entry) => entry.declaration),
  });
  const carrier = project.files.find((file) => file.path === "app/main.tsx")!;
  return buildPartitionedVersionArtifact({
    admissionConfiguration: { ...DEFAULT_ADMISSION_CONFIGURATION_V1, routing },
    project,
    tenantId: "tenant-env",
    profile: BOUNDED_SERVER_NF_PROFILE,
    base: {
      modulePath: carrier.path,
      imports: carrier.imports,
      serverOperations: project.serverOperations,
    },
    http: {
      projectScope: "project-env",
      structure: inventory.http,
      serverOnly: [...new Set(inventory.http.entries.map((entry) => entry.file))],
    },
  });
}

/** The client NF record of `files` from `app/main.tsx#App`: the record and its units. */
async function interpretedClient(files: Readonly<Record<string, string>>) {
  const project = await normalizeProjectModules(
    Object.entries(files).map(([path, source]) => ({ path, source })),
    { catalogRecords: NO_CATALOG_RECORDS_V1, admitsVehicleSpecifier: () => true },
  );
  const prepared = prepareApplicationClient({
    project,
    ssr: false,
    entry: "app/main.tsx#App",
    defaults: {
      defaultExecutor: { client: "interpreter", server: "interpreter" },
      interpreterProfile: "relaxed",
    },
    installedLibraryIdOf: (specifier: string) => `b3:lib-${specifier}`,
  });
  if (prepared === undefined) throw new Error("no client NF record");
  return prepared;
}

const OVERLONG = "N".repeat(257);

const PROJECT = {
  "app/main.tsx": [
    'import { Banner } from "./Banner";',
    'export async function region(): Promise<string> { "use server"; return process.env.SERVER_REGION ?? ""; }',
    'export async function label(): Promise<string> { "use server"; return import.meta.env.PUBLIC_REGION_LABEL ?? ""; }',
    "export function App() { return <main><Banner /></main>; }",
    "",
  ].join("\n"),
  // Imported only by a component: client code, never in the server graph.
  "app/Banner.tsx": "export function Banner() { return <p>{import.meta.env.PUBLIC_BANNER}</p>; }\n",
  // Nothing imports these. Client delivery is whole-project, so the client NF record still serves
  // the component; neither server module is in the native graph or the server NF record.
  "app/Orphan.tsx":
    "export function Orphan() { const { PUBLIC_ORPHAN } = import.meta.env; return <p>{PUBLIC_ORPHAN}</p>; }\n",
  "app/unused.ts": 'export function unused(): string { return process.env.UNUSED ?? ""; }\n',
  "app/unused-interpreted.ts":
    '"use interpreter";\nexport function unused(): string { return process.env.UNUSED_INTERPRETED ?? ""; }\n',
  // A server-only helper the route file imports.
  "app/signing.ts":
    "export function signingKey(): string { return process.env['SIGNING_KEY'] ?? \"\"; }\n",
  "app/routes/api/webhook.ts": [
    'import { signingKey } from "../../signing";',
    "export async function POST(): Promise<string> {",
    '  const key = "COMPUTED";',
    "  const { DESTRUCTURED, ALIASED: aliased, ...rest } = process.env;",
    "  // process.env.IN_COMMENT",
    '  const text = "process.env.IN_STRING";',
    '  return [process.env.FOO, process.env["BAR"], process.env[key], signingKey(), text, DESTRUCTURED, aliased, String(rest)].join(",");',
    "}",
    // Names `.env` cannot set: not the grammar, over 256 characters, reserved for the database.
    "export async function GET(): Promise<string> {",
    `  return [process.env["x-api-key"], process.env.${OVERLONG}, process.env.PGHOST, process.env["DATABASE_URL"]].join(",");`,
    "}",
    "",
  ].join("\n"),
  // A relaxed interpreted HTTP handler: a unit of the server NF record, not native ESM.
  "app/routes/api/hook.ts": [
    '"use interpreter";',
    "export function POST(): string {",
    "  const { PUBLIC_HOOK_NOTE } = import.meta.env;",
    '  return [process.env.HOOK_SECRET, process?.env?.HOOK_REGION, PUBLIC_HOOK_NOTE, process.env[String(1)]].join(",");',
    "}",
    "",
  ].join("\n"),
};

describe("environment names", () => {
  test("publication collects the literal reads of every profile it serves, and missing names follow .env", async () => {
    const artifact = await serverArtifact(PROJECT);
    const serverModules = artifact.serverModules ?? {};
    // The client-only, unreached and interpreted modules are outside the native server graph.
    for (const path of [
      "app/Banner.js",
      "app/Orphan.js",
      "app/unused.js",
      "app/unused-interpreted.js",
      "app/routes/api/hook.js",
    ]) {
      expect(Object.keys(serverModules)).not.toContain(path);
    }
    // The server runs nothing of the unreached interpreted module, so the server NF record has no
    // unit for it: only the kept statements of the units it has count.
    const server = issuedServerRecordOf(artifact.serverRecordId!)!;
    expect(
      [...server.units.values()]
        .map((bytes) => JSON.parse(new TextDecoder().decode(bytes)) as NfUnitV1)
        .map((unit) => [unit.path, unit.body])
        .sort(),
    ).toEqual([["app/routes/api/hook.ts", [0, 1]]]);
    // The server artifact lists what the emitted native graph reads (`process.env` member, index
    // and destructured keys; `import.meta.env` as its carrier) and what the record's kept
    // statements read (member, optional chain, destructured). Computed keys, comments and strings
    // name nothing; names `.env` cannot set are still listed here.
    expect(artifact.environmentNames).toEqual(
      [
        "ALIASED",
        "BAR",
        "DATABASE_URL",
        "DESTRUCTURED",
        "FOO",
        "HOOK_REGION",
        "HOOK_SECRET",
        OVERLONG,
        "PGHOST",
        "PUBLIC_HOOK_NOTE",
        "PUBLIC_REGION_LABEL",
        "SERVER_REGION",
        "SIGNING_KEY",
        "x-api-key",
      ].sort(),
    );
    // The names are part of the stored server artifact.
    expect(
      decodeAcceptedServerArtifact(encodeAcceptedServerArtifact(artifact)).environmentNames,
    ).toEqual(artifact.environmentNames);

    // A client unit reads only the statements its partition keeps: not main.tsx's server functions.
    const client = await interpretedClient({
      "app/main.tsx": PROJECT["app/main.tsx"],
      "app/Banner.tsx": PROJECT["app/Banner.tsx"],
      "app/Orphan.tsx": PROJECT["app/Orphan.tsx"],
    });
    expect([...client.units.values()].map((unit) => unit.unit.path).sort()).toEqual([
      "app/Banner.tsx",
      "app/Orphan.tsx",
      "app/main.tsx",
    ]);
    const clientNames = unitEnvironmentReadNamesV1(client.units.values());
    expect(clientNames).toEqual(["PUBLIC_BANNER", "PUBLIC_ORPHAN"]);

    // The publication lists both halves once each, without the names `.env` cannot set.
    const referenced = publicationEnvironmentNamesV1(artifact, {
      environmentNames: [...clientNames, "PUBLIC_REGION_LABEL"],
    });
    expect(referenced).toEqual([
      "ALIASED",
      "BAR",
      "DESTRUCTURED",
      "FOO",
      "HOOK_REGION",
      "HOOK_SECRET",
      "PUBLIC_BANNER",
      "PUBLIC_HOOK_NOTE",
      "PUBLIC_ORPHAN",
      "PUBLIC_REGION_LABEL",
      "SERVER_REGION",
      "SIGNING_KEY",
    ]);

    // A name read only by a client component and one read only by a relaxed handler are missing
    // until `.env` sets them.
    expect(missingEnvironmentNames(referenced, ["FOO", "BAR", "UNUSED"])).toEqual(
      expect.arrayContaining(["PUBLIC_BANNER", "HOOK_SECRET"]),
    );
    expect(
      missingEnvironmentNames(referenced, ["FOO", "BAR", "PUBLIC_BANNER", "HOOK_SECRET"]),
    ).toEqual([
      "ALIASED",
      "DESTRUCTURED",
      "HOOK_REGION",
      "PUBLIC_HOOK_NOTE",
      "PUBLIC_ORPHAN",
      "PUBLIC_REGION_LABEL",
      "SERVER_REGION",
      "SIGNING_KEY",
    ]);
    // Every listed name is one Helm's status reply admits.
    expect(() =>
      parseSecretsReplyV1({
        revision: 1,
        outcome: "status",
        digest: "a".repeat(64),
        names: [],
        values: [],
        missing: missingEnvironmentNames(referenced, []),
        malformed: [],
      }),
    ).not.toThrow();
  });

  test("a server artifact with server code and no names refuses instead of listing none", () => {
    const client = { environmentNames: ["PUBLIC_A"] };
    expect(publicationEnvironmentNamesV1({}, client)).toEqual(["PUBLIC_A"]);
    expect(() => publicationEnvironmentNamesV1({ serverModules: {} }, client)).toThrow(
      /lacks its environment names/,
    );
    expect(() => publicationEnvironmentNamesV1({ serverRecordId: "b3:record" }, client)).toThrow(
      /lacks its environment names/,
    );
    expect(() =>
      publicationEnvironmentNamesV1({ environmentNames: [] }, {} as typeof client),
    ).toThrow(/client publication lacks/);
  });
});
