import {
  decodeAcceptedProjectRevisionV3,
  acceptedAdmissionProofV3,
  acceptedProjectRevisionV3,
} from "@karst/authoring";
import { execFile as execFileCallback } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

import {
  AcceptedProjectHistoryRecoveryError,
  type AcceptedProjectHistoryReadOnly,
  type AcceptedProjectHistoryReadOnlyLoadedRevision,
} from "@karst/authoring/accepted-project-history";
import { SOLID_ECOSYSTEM, RELEASE_PATCHES } from "@karst/catalog/solid-ecosystem";
import { DEFAULT_ADMISSION_CONFIGURATION_V1 } from "../../authoring/src/project-revision-codecs.js";
import {
  assemblyMarkerBodyV1,
  catalogRecordDigestV1,
  instanceMarkerBodyV1,
  joinCatalogRecordsFileV1,
  resolveModuleExecutionSelection,
  type AdmissionConfigurationV1,
  type CatalogRecordResolverV1,
  type CatalogRecordV1,
  NO_CATALOG_RECORDS_V1,
} from "@karst/nf-core";
import { normalizeProjectModulesSync } from "@karst/nf-transform/project";
import {
  catalogAssemblyRecordV1,
  catalogInstanceSealsV1,
  createCatalogInstancesV1,
} from "../../project-service/src/catalog-instance.js";
import { readTreeCatalogRecordsV1 } from "../../project-service/src/tree-catalog-records.js";
import { normalizeSource } from "@karst/nf-transform/normalize-source";
import { executionDirectivesOfModuleV1 } from "../../authoring/src/nf-partition.js";
import { hashCanonicalId } from "@karst/crypto";
import { acceptedProjectRevisionIdV2, admitCompleteCanonicalProjectSource } from "@karst/atlas";
import { canonicalCompleteProjectAssetsV1 } from "@karst/authoring/project-session";
import {
  createProjectCatalogServing,
  nodeProjectRootFileSystem,
  openProjectAcceptedHistoryReadOnly,
  validateProjectRoot,
} from "@karst/project-service";
import { reserveLoopbackPort } from "@karst/project-service/local-process-lifecycle";
import {
  startNodeProjectService,
  type RunningNodeProjectService,
} from "@karst/project-service/node-project-service";
import { assessPortableEjectAdmissionV1 } from "@karst/project-service/portable-eject";
import { retainedAcceptedStylesheetV2 } from "@karst/project-service/publication";
import { describe, expect, it } from "vitest";

import {
  installTestDependencies,
  installTestReleasePackages,
  testRuntimeAuthority,
  TEST_NODE_PROJECT_SERVICE_DEPENDENCIES,
} from "../../project-service/test/project-dependencies-fixture.js";

import { admitEjectV5 } from "../src/admit-v5.js";
import { nodeProcessRunner, sanitizeInstallEnvironment } from "../src/create.js";
import { packageManagerPolicy, projectManifest } from "../src/create-templates.js";
import { confirmProjectControl } from "../src/project/control-client.js";
import {
  nodeEjectDependencies,
  runEjectCli,
  type EjectCommandDependencies,
} from "../src/eject-command.js";
import { acceptedRevisionFixture } from "./helpers/accepted-revision-fixture.js";
import {
  canonicalJson,
  ejectAcceptedProjectV2,
  PORTABLE_EJECT_STYLESHEET_PATH,
} from "../src/eject-v5.js";
import { writeEjectV5 } from "../src/write-v5.js";
import { nodeDuplexChannel } from "@karst/os/node";
import { npmPackArchive, RUNTIME_ARCHIVE } from "./helpers/runtime-archive.js";
import { SANS_FONT_FIXTURE } from "./helpers/sans-font.js";

const id = <P extends string>(prefix: P, digit: string): `${P}${string}` =>
  `${prefix}${digit.repeat(32)}` as `${P}${string}`;
const PNG = Uint8Array.from(
  Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl2nGQAAAAASUVORK5CYII=",
    "base64",
  ),
);

function loaded(
  source = "export default function App() { return <main>Hello</main>; }\n",
  admissionConfiguration: AdmissionConfigurationV1 = DEFAULT_ADMISSION_CONFIGURATION_V1,
  /** The project store's records, which the source's markers name. */
  catalogRecords?: CatalogRecordResolverV1,
): AcceptedProjectHistoryReadOnlyLoadedRevision {
  const head = {
    sessionId: "session:eject",
    walEpoch: "epoch:eject",
    seq: 3,
    projectId: id("npr2_b3:", "3"),
  };
  const sourceManifestId = id("sm1_b3:", "4");
  const projectAssetManifestId = id("pam1_b3:", "5");
  const acceptedRevisionId = acceptedProjectRevisionIdV2({
    head,
    sourceManifestId,
    projectAssetManifestId,
    normalizedProjectRevisionId: head.projectId,
  });
  const accepted = acceptedProjectRevisionV3({
    revision: 3,
    admissionConfiguration,
    acceptedRevisionId,
    head,
    sourceManifestId,
    projectAssetManifestId,
    normalizedProjectRevisionId: head.projectId,
    derivedManifestId: id("dm2_b3:", "6"),
    derivationAuthority: { kind: "derivation-context", derivationContextId: id("dc1_b3:", "7") },
    admission: acceptedAdmissionProofV3({
      revision: 3,
      preparedRevisionId: id("prep3_b3:", "8"),
      assessment: { kind: "admission-assessment", admissionAssessmentId: id("aa2_b3:", "9") },
    }),
    authoredSites: {
      rosterId: id("b3:", "a"),
      correspondenceId: id("pci1_b3:", "b"),
      lineageWitnessIds: [],
    },
    clientArtifactAuthorityId: `b3:${"c1".repeat(16)}`,
    serverArtifactAuthorityId: `b3:${"5e".repeat(16)}`,
  });
  const material = {
    source: {
      revision: 1,
      files: [
        {
          path: "src/app.css",
          kind: "stylesheet",
          bytes: new TextEncoder().encode("main { color: red; }\n"),
        },
        { path: "src/app.tsx", kind: "module", bytes: new TextEncoder().encode(source) },
      ],
    },
    assets: {
      revision: 1,
      assets: [{ path: "public/logo.png", bytes: PNG }],
    },
    // The retained normal form: export reads its execution directives, never recompiles.
    get normalized() {
      return acceptedRevisionFixture(
        [{ path: "src/app.tsx", kind: "module", text: source }],
        [],
        admissionConfiguration,
        [],
        catalogRecords,
      ).material.normalized;
    },
    sidecars: [],
  };
  return { accepted, material } as unknown as AcceptedProjectHistoryReadOnlyLoadedRevision;
}

async function output(input = loaded(), css = "/* accepted */\n") {
  const cssBytes = new TextEncoder().encode(css);
  const result = await ejectAcceptedProjectV2({
    loaded: input,
    name: "portable-app",
    stylesheet: {
      contentId: hashCanonicalId("b3:", cssBytes),
      bytes: cssBytes,
    },
  });
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
  return result;
}

describe("final portable eject", () => {
  it(
    "[T9S] exports accepted style history and freshly admits only its authored inputs",
    {
      timeout: 240_000,
    },
    async () => {
      const parent = await mkdtemp(join(tmpdir(), "karst-portable-eject-product-"));
      let service: RunningNodeProjectService | undefined;
      try {
        const root = join(parent, "original");
        await mkdir(join(root, "src"), { recursive: true });
        await writeFile(
          join(root, "karst.config.json"),
          JSON.stringify({
            data: { database: { kind: "pglite" } },
            agent: { protocols: ["patch"] },
            authoring: { nativeFilesystem: true },
          }),
        );
        const app = (classes: string) =>
          'import "./App.css";\n' +
          `export default function App() { return <main class="${classes}">Portable</main>; }\n`;
        await writeFile(join(root, "src/app.tsx"), app("p-4"));
        await writeFile(join(root, "src/App.css"), '@import "tailwindcss";\n');
        await installTestReleasePackages(root);
        const installed = await installTestDependencies(root);
        const project = await validateProjectRoot(root, nodeProjectRootFileSystem);
        service = await startNodeProjectService(
          project,
          {
            browserPort: await reserveLoopbackPort(),
          },
          {
            ...TEST_NODE_PROJECT_SERVICE_DEPENDENCIES,
            projectDependencies: installed,
          },
        );
        await expect
          .poll(() => service!.status().then((status) => status.delivery), {
            timeout: 60_000,
            interval: 100,
          })
          .toMatchObject({ kind: "served", acceptedHead: { seq: 0 } });
        for (const [index, classes] of ["p-4 grid", "p-4"].entries()) {
          await writeFile(join(root, "src/app.tsx"), app(classes));
          const expectedSeq = index + 1;
          await expect
            .poll(
              async () => {
                const status = await service!.status();
                if (
                  status.bindingPhase === "awaiting-confirmation" &&
                  status.confirmation.kind === "required"
                ) {
                  const confirmed = await confirmProjectControl(
                    project,
                    nodeDuplexChannel,
                    status.confirmation.patchId,
                  );
                  expect(confirmed.outcome).toMatchObject({
                    kind: "accepted",
                    acceptedHead: { seq: expectedSeq },
                  });
                  return confirmed.status.delivery;
                }
                return status.delivery;
              },
              {
                timeout: 60_000,
                interval: 100,
              },
            )
            .toMatchObject({ kind: "served", acceptedHead: { seq: expectedSeq } });
        }
        await service.close();
        service = undefined;
        const history = await openProjectAcceptedHistoryReadOnly(project);
        let retained: AcceptedProjectHistoryReadOnlyLoadedRevision;
        try {
          const selector = history.currentSelector();
          if (selector === null) throw new Error("portable fixture has no accepted history");
          retained = await history.loadAcceptedRevisionMaterial(selector);
        } finally {
          await history.close();
        }
        const stylesheet = await retainedAcceptedStylesheetV2(retained);
        if (stylesheet === null) throw new Error("portable fixture has no accepted stylesheet");
        expect(new TextDecoder().decode(stylesheet.bytes)).toContain(".grid");
        const ejected = await ejectAcceptedProjectV2({
          loaded: retained,
          name: "portable-history",
          stylesheet,
          release: RELEASE,
        });
        if (!ejected.ok) throw new Error(JSON.stringify(ejected.diagnostics));
        expect(ejected.files.get(PORTABLE_EJECT_STYLESHEET_PATH)).toEqual(stylesheet.bytes);
        const exported = join(parent, "exported");
        expect(await writeEjectV5(ejected.files, exported)).toEqual({ ok: true });
        const authored = await admitEjectV5(exported);
        if (!authored.ok) throw new Error(JSON.stringify(authored.diagnostics));
        expect(authored.source).toEqual(retained.material.source);
        expect(authored.assets).toEqual(retained.material.assets);
        expect(
          new TextDecoder().decode(
            authored.source.files.find((file) => file.path === "src/app.tsx")!.bytes,
          ),
        ).toBe(app("p-4"));
        expect(
          authored.source.files.some((file) => file.path === PORTABLE_EJECT_STYLESHEET_PATH),
        ).toBe(false);

        const freshRoot = join(parent, "fresh");
        await mkdir(freshRoot);
        await installTestReleasePackages(freshRoot);
        const freshInstalled = await installTestDependencies(freshRoot);
        const admission = {
          projectRoot: freshRoot,
          installedRuntimeAuthority: testRuntimeAuthority(freshInstalled),
          admissionConfiguration: {
            defaultExecutor: { client: "esm", server: "esm" } as const,
            interpreterProfile: "relaxed" as const,
            ssr: false,
            candidateDiscoveryMode: "tailwind-scanner" as const,
          },
          servingProjection: createProjectCatalogServing().servingProjection,
          admissionConfirmations: true,
          typeChecker: "tsrs" as const,
          entryModule: "src/app.tsx",
        };
        const reference = await assessPortableEjectAdmissionV1({
          ...admission,
          source: retained.material.source,
          assets: retained.material.assets,
        });
        const imported = await assessPortableEjectAdmissionV1({
          ...admission,
          source: authored.source,
          assets: authored.assets,
        });
        expect(reference.kind, JSON.stringify(reference)).toBe("admitted");
        expect(imported.kind, JSON.stringify(imported)).toBe("admitted");
        if (reference.kind !== "admitted" || imported.kind !== "admitted") {
          throw new Error("portable fixture did not reach fresh admission");
        }
        expect(imported.prepared).toEqual(reference.prepared);
        expect(imported.assessment).toEqual(reference.assessment);
        expect(imported.prepared.preparedId).not.toBe(
          retained.accepted.admission.preparedRevisionId,
        );
        expect(imported.assessment.assessmentId).not.toBe(
          retained.accepted.admission.assessment.admissionAssessmentId,
        );
        expect(imported.prepared.sourceManifestId).toBe(retained.accepted.sourceManifestId);
        expect(imported.prepared.projectAssetManifestId).toBe(
          retained.accepted.projectAssetManifestId,
        );

        // Exported source may import an ecosystem package absent from the base roster: fresh
        // preparation selects its membership and still gates it. The entry renders its own
        // `createRouter` table.
        const routed = admitCompleteCanonicalProjectSource({
          revision: 1,
          files: Object.freeze([
            Object.freeze({
              path: "src/app.tsx",
              kind: "module" as const,
              bytes: new TextEncoder().encode(
                'import { createRouter } from "@solidjs/router";\n' +
                  "function Home() { return <main>Portable</main>; }\n" +
                  'const Router = createRouter({ routes: [{ path: "/", component: Home }] });\n' +
                  "export default function App() { return <Router>{(props) => props.children}</Router>; }\n",
              ),
            }),
          ]),
        });
        const routedAdmissionConfiguration = {
          ...admission.admissionConfiguration,
          candidateDiscoveryMode: "nf" as const,
        };
        const routedAdmission = await assessPortableEjectAdmissionV1({
          ...admission,
          admissionConfiguration: routedAdmissionConfiguration,
          source: routed,
          assets: canonicalCompleteProjectAssetsV1(
            { revision: 1, assets: Object.freeze([]) },
            routed.files.map((file) => file.path),
          ),
        });
        expect(routedAdmission, JSON.stringify(routedAdmission)).toMatchObject({
          kind: "admitted",
          assessment: { outcome: "allow" },
          prepared: {
            preparedId: expect.stringMatching(/^prep3_b3:[0-9a-f]{32}$/u),
            normalizedProjectRevisionId: expect.stringMatching(/^npr2_b3:[0-9a-f]{32}$/u),
            sourceManifestId: expect.stringMatching(/^sm1_b3:[0-9a-f]{32}$/u),
            projectAssetManifestId: expect.stringMatching(/^pam1_b3:[0-9a-f]{32}$/u),
          },
        });
        // Assets that together pass one save's history record, as several saves build them, still
        // admit: eject admission prepares and gates, and never commits.
        const largeAssets = await assessPortableEjectAdmissionV1({
          ...admission,
          admissionConfiguration: routedAdmissionConfiguration,
          source: routed,
          assets: canonicalCompleteProjectAssetsV1(
            {
              revision: 1,
              assets: [
                { path: "public/a.txt", bytes: new Uint8Array(9_000_000).fill(0x61) },
                { path: "public/b.txt", bytes: new Uint8Array(9_000_000).fill(0x62) },
              ],
            },
            routed.files.map((file) => file.path),
          ),
        });
        expect(largeAssets.kind, JSON.stringify(largeAssets).slice(0, 2_000)).toBe("admitted");

        // Eject by revision: an earlier accepted revision exports its own sources.
        const page = await (async () => {
          const reader = await openProjectAcceptedHistoryReadOnly(project);
          try {
            return await reader.readHistoryPage({ limit: 10 });
          } finally {
            await reader.close();
          }
        })();
        const middle = page.entries.find((entry) => entry.sequence === 1)!.annotation.accepted;
        const out: string[] = [];
        const errors: string[] = [];
        const cli = (...args: string[]) =>
          runEjectCli(args, {
            ...nodeEjectDependencies(),
            cwd: root,
            releasePolicy: async () => RELEASE,
            io: { out: (message) => out.push(message), error: (message) => errors.push(message) },
          });
        const byRevision = join(parent, "by-revision");
        expect(
          await cli(
            byRevision,
            "--revision",
            middle.acceptedRevisionId,
            "--record",
            middle.acceptedRecordId,
          ),
        ).toBe(0);
        expect(out.join("\n")).toContain(middle.acceptedRevisionId);
        expect(await readFile(join(byRevision, "src/app.tsx"), "utf8")).toBe(app("p-4 grid"));
        const head = join(parent, "by-head");
        expect(await cli(head)).toBe(0);
        expect(await readFile(join(head, "src/app.tsx"), "utf8")).toBe(app("p-4"));

        // One flag alone refuses as a usage error; nothing is written.
        const alone = join(parent, "alone");
        expect(await cli(alone, "--revision", middle.acceptedRevisionId)).toBe(2);
        expect(await cli(alone, "--record", middle.acceptedRecordId)).toBe(2);
        // Malformed ids and repeated flags are usage errors too.
        expect(await cli(alone, "--revision", "nope", "--record", "nope")).toBe(2);
        expect(
          await cli(
            alone,
            "--revision",
            middle.acceptedRevisionId,
            "--revision",
            middle.acceptedRevisionId,
            "--record",
            middle.acceptedRecordId,
          ),
        ).toBe(2);
        await expect(readFile(alone)).rejects.toMatchObject({ code: "ENOENT" });

        // A pair that is not an accepted revision of this project refuses and writes nothing.
        errors.length = 0;
        const unknown = join(parent, "unknown");
        expect(
          await cli(unknown, "--revision", id("apr2_b3:", "e"), "--record", id("aprr3_b3:", "e")),
        ).toBe(1);
        expect(
          await cli(
            unknown,
            "--revision",
            middle.acceptedRevisionId,
            "--record",
            id("aprr3_b3:", "e"),
          ),
        ).toBe(1);
        expect(
          errors.filter((message) => message.startsWith("KST_EJECT_PROJECT_NOT_EXPORTABLE")),
        ).toHaveLength(2);
        await expect(readFile(unknown)).rejects.toMatchObject({ code: "ENOENT" });
      } finally {
        await service?.close();
        await rm(parent, { recursive: true, force: true });
      }
    },
  );

  it("exports exact authored source, public assets, and derived accepted CSS without re-normalizing", async () => {
    const accepted = loaded();
    const ejected = await output(accepted);
    const stylesheetContentId = hashCanonicalId(
      "b3:",
      new TextEncoder().encode("/* accepted */\n"),
    );
    expect(ejected.manifest).toMatchObject({
      kind: "portable-eject",
      revision: 3,
      name: "portable-app",
      accepted: {
        acceptedRevisionId: accepted.accepted.acceptedRevisionId,
        acceptedRecordId: accepted.accepted.acceptedRecordId,
      },
      sourceManifestId: id("sm1_b3:", "4"),
      projectAssetManifestId: id("pam1_b3:", "5"),
      stylesheet: { path: PORTABLE_EJECT_STYLESHEET_PATH, contentId: stylesheetContentId },
    });
    expect(ejected.files.get("public/logo.png")).toEqual(PNG);

    const dir = await mkdtemp(join(tmpdir(), "karst-portable-eject-"));
    const target = join(dir, "out");
    expect(await writeEjectV5(ejected.files, target)).toEqual({ ok: true });
    const admitted = await admitEjectV5(target);
    expect(admitted.ok).toBe(true);
    if (!admitted.ok) return;
    expect(admitted.source.files.map((file) => file.path)).toEqual(["src/app.css", "src/app.tsx"]);
    expect(admitted.assets.assets[0]?.bytes).toEqual(PNG);
    expect(admitted.source.files.some((file) => file.path === PORTABLE_EJECT_STYLESHEET_PATH)).toBe(
      false,
    );
  });

  it("exports the checkpoint's admitted defaults, inherited strict interpretation included", async () => {
    const source = `export function strictValue() { "use server"; return 1; }\n`;
    const earlier = loaded(source);
    const strict = loaded(source, {
      ...DEFAULT_ADMISSION_CONFIGURATION_V1,
      defaultExecutor: { client: "interpreter", server: "interpreter" },
      interpreterProfile: "strict",
    });
    const original = await output(earlier);
    const successor = await output(strict);
    expect(original.manifest.executionContract.modules).toEqual([
      { modulePath: "src/app.tsx", client: "esm", server: "esm", interpreterProfile: "relaxed" },
    ]);
    expect(successor.manifest.executionContract.modules).toEqual([
      {
        modulePath: "src/app.tsx",
        client: "interpreter",
        server: "interpreter",
        interpreterProfile: "strict",
      },
    ]);
    const proof = decodeAcceptedProjectRevisionV3(
      Buffer.from(successor.manifest.executionContract.acceptedRecordBase64, "base64"),
    );
    expect(proof).toEqual(strict.accepted);
    expect(proof.admissionConfiguration).toEqual(strict.accepted.admissionConfiguration);
    expect(successor.files.get("src/app.tsx")).toEqual(strict.material.source.files[1]!.bytes);
  });

  it("exports the module directive selection the gate reads from NF", async () => {
    const app = "export default function App() { return <main>Hello</main>; }\n";
    const sources = [
      app,
      `"use esm";\n${app}`,
      `"use interpreter";\n${app}`,
      `"use interpreter";\n"use strict-profile";\n${app}`,
      `"use relaxed";\n"use interpreter";\n${app}`,
      `"use strict-profile";\n${app}`,
      `"use server";\n"use interpreter";\nexport function read() { return 1; }\n`,
    ];
    const strictInterpreter: AdmissionConfigurationV1 = {
      ...DEFAULT_ADMISSION_CONFIGURATION_V1,
      defaultExecutor: { client: "interpreter", server: "interpreter" },
      interpreterProfile: "strict",
    };
    for (const defaults of [DEFAULT_ADMISSION_CONFIGURATION_V1, strictInterpreter]) {
      for (const source of sources) {
        const gate = executionDirectivesOfModuleV1(
          await normalizeSource(source, { catalogRecords: NO_CATALOG_RECORDS_V1 }),
          "src/app.tsx",
        );
        expect(gate.diagnostics).toEqual([]);
        const selected = resolveModuleExecutionSelection({
          sourceOwner: "project",
          defaults,
          directives: gate.directives,
        });
        if (!selected.ok)
          throw new Error(`gate refused ${JSON.stringify(source)}: ${selected.reason}`);
        expect(
          (await output(loaded(source, defaults))).manifest.executionContract.modules,
          source,
        ).toEqual([{ modulePath: "src/app.tsx", ...selected.selection }]);
      }
    }
  });

  it("refuses a retained stylesheet whose claimed identity differs from its bytes", async () => {
    const result = await ejectAcceptedProjectV2({
      loaded: loaded(),
      name: "portable-app",
      stylesheet: {
        contentId: id("b3:", "6"),
        bytes: new TextEncoder().encode("/* different bytes */\n"),
      },
    });
    expect(result).toEqual({
      ok: false,
      diagnostics: [expect.objectContaining({ code: "KST_EJECT_INTEGRITY_FAILED" })],
    });
  });

  it("never treats a new output roster as authority to overwrite an existing path", async () => {
    const ejected = await output();
    const parent = await mkdtemp(join(tmpdir(), "karst-portable-eject-owner-"));
    const target = join(parent, "out");
    expect(await writeEjectV5(ejected.files, target)).toEqual({ ok: true });
    const refused = await writeEjectV5(ejected.files, target);
    expect(refused.ok).toBe(false);
    expect(await readFile(join(target, "src/app.tsx"), "utf8")).toContain("Hello");
    expect(await readFile(join(target, "public/logo.png"))).toEqual(Buffer.from(PNG));
  });

  it("refuses foreign files, symlinks, roster changes, and malformed output without partial writes", async () => {
    const ejected = await output();
    const parent = await mkdtemp(join(tmpdir(), "karst-portable-eject-refuse-"));
    const foreign = join(parent, "foreign");
    await writeFile(foreign, "keep", "utf8");
    const target = join(parent, "out");
    const files = new Map(ejected.files);
    files.set("foreign", new Uint8Array([1]));
    expect((await writeEjectV5(files, target)).ok).toBe(false);
    await expect(readFile(target)).rejects.toMatchObject({ code: "ENOENT" });

    expect(await writeEjectV5(ejected.files, target)).toEqual({ ok: true });
    await symlink(foreign, join(target, "extra-link"));
    const symlinkRefusal = await writeEjectV5(ejected.files, target);
    expect(symlinkRefusal.ok).toBe(false);
    expect(await readFile(foreign, "utf8")).toBe("keep");

    const base = loaded();
    const differentRoster = await output({
      ...base,
      material: {
        source: base.material.source,
        assets: { revision: 1, assets: [] },
        assetRefs: [],
        normalized: base.material.normalized,
        sidecars: [],
      },
    } as AcceptedProjectHistoryReadOnlyLoadedRevision);
    expect((await writeEjectV5(differentRoster.files, target)).ok).toBe(false);
  });

  it("re-admission verifies every emitted byte and refuses injected historical metadata", async () => {
    const ejected = await output();
    const parent = await mkdtemp(join(tmpdir(), "karst-portable-eject-tamper-"));
    const dir = join(parent, "out");
    expect(await writeEjectV5(ejected.files, dir)).toEqual({ ok: true });
    await writeFile(join(dir, "public/logo.png"), Uint8Array.of(1, 2, 3));
    expect((await admitEjectV5(dir)).ok).toBe(false);

    const cleanParent = await mkdtemp(join(tmpdir(), "karst-portable-eject-schema-"));
    const clean = join(cleanParent, "out");
    expect(await writeEjectV5(ejected.files, clean)).toEqual({ ok: true });
    const manifest = JSON.parse(await readFile(join(clean, "eject.json"), "utf8")) as Record<
      string,
      unknown
    >;
    manifest.compilePins = { attacker: true };
    await writeFile(join(clean, "eject.json"), JSON.stringify(manifest), "utf8");
    expect((await admitEjectV5(clean)).ok).toBe(false);

    const mismatchParent = await mkdtemp(join(tmpdir(), "karst-portable-eject-identity-"));
    const mismatch = join(mismatchParent, "out");
    expect(await writeEjectV5(ejected.files, mismatch)).toEqual({ ok: true });
    const identity = JSON.parse(await readFile(join(mismatch, "eject.json"), "utf8")) as {
      accepted: { acceptedRevisionId: string };
    };
    identity.accepted.acceptedRevisionId = id("apr2_b3:", "f");
    await writeFile(join(mismatch, "eject.json"), canonicalJson(identity), "utf8");
    expect((await admitEjectV5(mismatch)).ok).toBe(false);
  });

  it("re-admits equal authored bytes identically despite unrelated accepted history and derived CSS", async () => {
    const first = await output(loaded(), "/* history one */\n");
    const secondLoaded = loaded();
    const secondHead = {
      ...secondLoaded.accepted.head,
      sessionId: "session:other",
      walEpoch: "epoch:other",
    };
    const secondRevisionId = acceptedProjectRevisionIdV2({
      head: secondHead,
      sourceManifestId: secondLoaded.accepted.sourceManifestId,
      projectAssetManifestId: secondLoaded.accepted.projectAssetManifestId,
      normalizedProjectRevisionId: secondHead.projectId,
    });
    const second = await output(
      {
        ...secondLoaded,
        accepted: acceptedProjectRevisionV3({
          ...secondLoaded.accepted,
          acceptedRevisionId: secondRevisionId,
          head: secondHead,
        }),
      },
      "/* history two */\n",
    );
    const firstParent = await mkdtemp(join(tmpdir(), "karst-portable-eject-converge-a-"));
    const secondParent = await mkdtemp(join(tmpdir(), "karst-portable-eject-converge-b-"));
    const firstDir = join(firstParent, "out");
    const secondDir = join(secondParent, "out");
    expect(await writeEjectV5(first.files, firstDir)).toEqual({ ok: true });
    expect(await writeEjectV5(second.files, secondDir)).toEqual({ ok: true });
    const [left, right] = await Promise.all([admitEjectV5(firstDir), admitEjectV5(secondDir)]);
    expect(left.ok && right.ok).toBe(true);
    if (!left.ok || !right.ok) return;
    expect(left.source).toEqual(right.source);
    expect(left.assets).toEqual(right.assets);
  });
});

/** A reader over one fixed revision, as the read-only open returns it. */
function reader(
  revision: AcceptedProjectHistoryReadOnlyLoadedRevision,
): AcceptedProjectHistoryReadOnly {
  const current = Object.freeze({
    head: revision.accepted.head,
    acceptedRevisionId: revision.accepted.acceptedRevisionId,
    acceptedRecordId: revision.accepted.acceptedRecordId,
  });
  return {
    currentSelector: () => current,
    loadAcceptedRevisionMaterial: async (selector: {
      acceptedRevisionId: string;
      acceptedRecordId: string;
    }) => {
      if (selector.acceptedRecordId !== current.acceptedRecordId) {
        throw new AcceptedProjectHistoryRecoveryError([
          {
            code: "KST_HISTORY_INTEGRITY_FAILED",
            fault: "system",
            repair: {
              id: "report-system-fault",
              params: { component: "accepted-history-integrity", reason: "history-gap" },
            },
          },
        ] as never);
      }
      return revision;
    },
    close: async () => undefined,
  } as unknown as AcceptedProjectHistoryReadOnly;
}

const execFile = promisify(execFileCallback);
const LOCAL_KARST = "file:.karst-release/karst.tgz";
// The release's reviewed lifecycle approvals; the installed fixture reaches protobufjs through Pi.
const ALLOW_BUILDS = ["bufferutil", "esbuild", "protobufjs", "utf-8-validate"];
// The release owns every release patch; the install fixture declares each patched package.
const RELEASE = {
  allowBuilds: ALLOW_BUILDS,
  packages: {
    packages: {},
    pins: [],
    patches: RELEASE_PATCHES.map(({ name, version }) => ({ name, version })),
  },
  sansFont: () => SANS_FONT_FIXTURE,
  runtimeArchive: async () => RUNTIME_ARCHIVE,
};
const integrity = (bytes: Uint8Array) =>
  `sha512-${createHash("sha512").update(bytes).digest("base64")}`;
/** A pnpm lockfile recording the local karst archive by `archive`'s digest. */
const localKarstLock = (archive: Uint8Array) => `lockfileVersion: '9.0'

importers:

  .:
    dependencies:
      karst:
        specifier: ${LOCAL_KARST}
        version: ${LOCAL_KARST}

packages:

  karst@${LOCAL_KARST}:
    resolution: {integrity: ${integrity(archive)}, tarball: ${LOCAL_KARST}}
    version: 0.0.0

snapshots:

  karst@${LOCAL_KARST}: {}
`;
const APP_SOURCE = [
  {
    path: "src/app.tsx",
    kind: "module",
    text: "export default function App() { return <main>Hello</main>; }\n",
  },
];

async function run(command: string, args: readonly string[], cwd: string) {
  return execFile(command, args, {
    cwd,
    env: sanitizeInstallEnvironment(),
    timeout: 300_000,
    maxBuffer: 64 * 1024 * 1024,
  }).catch((error: { code?: unknown; stdout?: string; stderr?: string }) => {
    throw new Error(
      `${command} ${args.join(" ")} exited ${String(error.code)}\n${error.stdout}\n${error.stderr}`,
    );
  });
}

/** A Karst project root eject can validate, holding the release archive its `file:` dependency names. */
async function projectRoot(parent: string, archive: Uint8Array): Promise<string> {
  const root = join(parent, "project");
  await mkdir(join(root, ".karst-release"), { recursive: true });
  await writeFile(join(root, ".karst-release/karst.tgz"), archive);
  await writeFile(
    join(root, "karst.config.json"),
    JSON.stringify({
      data: { database: { kind: "pglite" } },
      agent: { protocols: ["patch"] },
      authoring: { nativeFilesystem: false },
    }),
  );
  return root;
}

function ejectDependencies(
  root: string,
  revision: AcceptedProjectHistoryReadOnlyLoadedRevision,
  errors: string[],
  overrides: Partial<EjectCommandDependencies> = {},
): EjectCommandDependencies {
  return {
    ...nodeEjectDependencies(),
    cwd: root,
    openHistory: async () => reader(revision),
    releasePolicy: async () => RELEASE,
    processRunner: nodeProcessRunner,
    io: {
      out: () => undefined,
      error: (message) => {
        errors.push(message);
      },
    },
    ...overrides,
  };
}

describe("ejected dependency files", () => {
  it("writes the accepted dependency files, the regenerated policy and the project's release archive", async () => {
    const parent = await mkdtemp(join(tmpdir(), "karst-eject-dependencies-"));
    try {
      const archive = Uint8Array.of(1, 2, 3);
      const root = await projectRoot(parent, archive);
      const dependencies = [
        { path: ".karst/vendor/lock.json", bytes: new TextEncoder().encode("{}\n") },
        {
          path: "package.json",
          bytes: new TextEncoder().encode(
            projectManifest("app", LOCAL_KARST, "pnpm", "12.3.4", ALLOW_BUILDS),
          ),
        },
        { path: "pnpm-lock.yaml", bytes: new TextEncoder().encode(localKarstLock(archive)) },
      ];
      const revision = acceptedRevisionFixture(
        APP_SOURCE,
        [],
        DEFAULT_ADMISSION_CONFIGURATION_V1,
        dependencies,
      );
      const errors: string[] = [];
      const out = join(parent, "out");
      expect(
        await runEjectCli([out], ejectDependencies(root, revision, errors)),
        errors.join("\n"),
      ).toBe(0);
      for (const file of dependencies)
        expect(new Uint8Array(await readFile(join(out, file.path))), file.path).toEqual(file.bytes);
      for (const file of packageManagerPolicy("pnpm", undefined, ALLOW_BUILDS)) {
        expect(await readFile(join(out, file.path), "utf8"), file.path).toBe(file.content);
      }
      expect(new Uint8Array(await readFile(join(out, ".karst-release/karst.tgz")))).toEqual(
        archive,
      );
      // Re-admission recovers the accepted dependency files with the authored source.
      const admitted = await admitEjectV5(out);
      if (!admitted.ok) throw new Error(JSON.stringify(admitted.diagnostics));
      expect((admitted.source.dependencies ?? []).map((file) => [file.path, file.bytes])).toEqual(
        dependencies.map((file) => [file.path, file.bytes]),
      );
      expect(admitted.manifest.policy?.map((row) => row.path)).toEqual(
        [".npmrc", ...RELEASE_PATCHES.map((patch) => patch.path), "pnpm-workspace.yaml"].sort(),
      );
      await writeFile(join(out, "pnpm-workspace.yaml"), "packages: []\n");
      expect((await admitEjectV5(out)).ok).toBe(false);

      // A registry karst dependency needs no archive; a missing archive refuses and writes nothing.
      const registry = acceptedRevisionFixture(APP_SOURCE, [], DEFAULT_ADMISSION_CONFIGURATION_V1, [
        {
          path: "package.json",
          bytes: new TextEncoder().encode(
            projectManifest("app", "0.0.0-dev.g" + "0".repeat(40), "npm", "12.0.2", ALLOW_BUILDS),
          ),
        },
      ]);
      expect(
        await runEjectCli([join(parent, "registry")], ejectDependencies(root, registry, errors)),
        errors.join("\n"),
      ).toBe(0);
      expect(existsSync(join(parent, "registry/.karst-release"))).toBe(false);
      expect(await readFile(join(parent, "registry/patches/apply.mjs"), "utf8")).toContain(
        "PATCHES",
      );
      // The tree installs frozen against the accepted lockfile: another archive refuses.
      await writeFile(join(root, ".karst-release/karst.tgz"), Uint8Array.of(4));
      expect(
        await runEjectCli([join(parent, "other")], ejectDependencies(root, revision, errors)),
      ).toBe(1);
      expect(errors.at(-1)).toMatch(
        /^KST_EJECT_PROJECT_NOT_EXPORTABLE the project's \.karst-release\/karst\.tgz \(sha512-\S+\) is not the archive the accepted lockfile records/u,
      );
      expect(existsSync(join(parent, "other"))).toBe(false);
      await rm(join(root, ".karst-release"), { recursive: true });
      expect(
        await runEjectCli([join(parent, "missing")], ejectDependencies(root, revision, errors)),
      ).toBe(1);
      expect(errors.at(-1)).toMatch(
        /^KST_EJECT_PROJECT_NOT_EXPORTABLE the accepted package.json depends on file:\.karst-release\/karst\.tgz/u,
      );
      expect(existsSync(join(parent, "missing"))).toBe(false);
    } finally {
      await rm(parent, { recursive: true, force: true });
    }
  });

  // Real managers: resolving the fixture project and the native export's server packages reads the
  // npm registry; the frozen installs then run with `--prefer-offline` (pnpm) or from the npm cache.
  it.each(["npm", "pnpm"] as const)(
    "an ejected %s project installs frozen in a fresh directory, portable and native",
    {
      timeout: 600_000,
    },
    async (manager) => {
      const parent = await mkdtemp(join(tmpdir(), `karst-eject-install-${manager}-`));
      try {
        // A stand-in karst archive for the project's `file:` dependency, and another for the
        // runtime archive the native tree embeds.
        const packageDirectory = join(parent, "karst-package", "package");
        await mkdir(packageDirectory, { recursive: true });
        await writeFile(
          join(packageDirectory, "package.json"),
          JSON.stringify({
            name: "karst",
            version: "0.0.0-eject.1",
            type: "module",
            exports: { ".": "./index.js" },
          }),
        );
        await writeFile(join(packageDirectory, "index.js"), "export {};\n");
        await run(
          "tar",
          ["-czf", join(parent, "karst.tgz"), "-C", join(parent, "karst-package"), "package"],
          parent,
        );
        const archive = new Uint8Array(await readFile(join(parent, "karst.tgz")));
        const runtime = npmPackArchive({
          name: "karst",
          version: "0.0.0-runtime.1",
          type: "module",
        });

        // The project: the release's policy files and every package they patch (pnpm refuses an
        // unused patch), resolved by the manager.
        const root = await projectRoot(parent, archive);
        const manifest = {
          name: "eject-install",
          version: "0.0.0",
          private: true,
          type: "module",
          dependencies: {
            ...Object.fromEntries(RELEASE_PATCHES.map((patch) => [patch.name, patch.version])),
            "solid-js": SOLID_ECOSYSTEM["solid-js"],
            karst: LOCAL_KARST,
          },
          ...(manager === "npm"
            ? {
                scripts: { postinstall: "node patches/apply.mjs" },
                // As `karst create` writes them: `solid-js` and `@solidjs/web` resolve to the
                // declared copies, with no override.
                overrides: { "@solidjs/signals": SOLID_ECOSYSTEM["@solidjs/signals"] },
              }
            : {}),
        };
        await writeFile(join(root, "package.json"), `${JSON.stringify(manifest, null, 2)}\n`);
        for (const file of packageManagerPolicy(manager, undefined, ALLOW_BUILDS)) {
          await mkdir(join(root, file.path, ".."), { recursive: true });
          await writeFile(join(root, file.path), file.content);
        }
        const lockfile = manager === "npm" ? "package-lock.json" : "pnpm-lock.yaml";
        await run(
          manager,
          manager === "npm"
            ? ["install", "--package-lock-only", "--ignore-scripts"]
            : ["install", "--lockfile-only"],
          root,
        );
        const revision = acceptedRevisionFixture(
          APP_SOURCE,
          [],
          DEFAULT_ADMISSION_CONFIGURATION_V1,
          await Promise.all(
            [lockfile, "package.json"].sort().map(async (path) => ({
              path,
              bytes: new Uint8Array(await readFile(join(root, path))),
            })),
          ),
        );

        // `hostHooks`: whether the host-only patches (the router's, Pi's) apply; Kobalte's applies either way.
        const frozen = async (dir: string, karst: string, hostHooks: boolean) => {
          const before = await readFile(join(dir, lockfile));
          if (manager === "npm") {
            await run("npm", ["ci", "--ignore-scripts"], dir);
            const applied = (await run("node", ["patches/apply.mjs"], dir)).stdout;
            for (const patch of RELEASE_PATCHES) {
              const expected = hostHooks || patch.name === "@kobalte/core";
              expect(applied.includes(`applied ${patch.path}`), patch.path).toBe(expected);
            }
          } else {
            await run("pnpm", ["install", "--frozen-lockfile", "--prefer-offline"], dir);
          }
          expect(await readFile(join(dir, lockfile))).toEqual(before);
          if (manager === "npm") {
            // One Solid runtime: no edge nests its own copy.
            const packages = Object.keys(
              (JSON.parse(before.toString("utf8")) as { packages: Record<string, unknown> })
                .packages,
            );
            for (const name of ["solid-js", "@solidjs/web", "@solidjs/signals"])
              expect(packages.filter((path) => path.endsWith(`node_modules/${name}`))).toEqual([
                `node_modules/${name}`,
              ]);
          }
          const version = async (name: string) =>
            (
              JSON.parse(
                await readFile(join(dir, "node_modules", name, "package.json"), "utf8"),
              ) as { version: string }
            ).version;
          expect(await version("karst")).toBe(karst);
          expect(await version("solid-js")).toBe(SOLID_ECOSYSTEM["solid-js"]);
          const router = await readFile(
            join(dir, "node_modules", "@solidjs/router", "dist", "index.js"),
            "utf8",
          );
          expect(router.includes("_$onHydrationAdopt")).toBe(hostHooks);
          // Pi's agent loop is patched where the release's agent runs; the runtime archive has none.
          const agentLoop = await readFile(
            join(dir, "node_modules", "@earendil-works/pi-agent-core", "dist", "agent-loop.js"),
            "utf8",
          );
          expect(agentLoop.includes("error.toolResult")).toBe(hostHooks);
          return version;
        };

        const errors: string[] = [];
        const portable = join(parent, "portable");
        expect(
          await runEjectCli([portable], ejectDependencies(root, revision, errors)),
          errors.join("\n"),
        ).toBe(0);
        await frozen(portable, "0.0.0-eject.1", true);

        const native = join(parent, "native");
        expect(
          await runEjectCli(
            [native, "--native"],
            ejectDependencies(root, revision, errors, {
              releasePolicy: async () => ({ ...RELEASE, runtimeArchive: async () => runtime }),
            }),
          ),
          errors.join("\n"),
        ).toBe(0);
        // The manager wrote only the lockfile, in the project's format, and the manifest names its bytes.
        expect(existsSync(join(native, "node_modules"))).toBe(false);
        expect(
          existsSync(join(native, manager === "npm" ? "pnpm-lock.yaml" : "package-lock.json")),
        ).toBe(false);
        expect((await admitEjectV5(native)).ok).toBe(true);
        // The manager re-resolved `karst` to the embedded runtime archive.
        // It runs Solid, its web runtime and the router stock.
        const version = await frozen(native, "0.0.0-runtime.1", false);
        expect(await version("pg")).toBe("8.22.0");
        expect(await version("drizzle-kit")).toBe("1.0.0-rc.5");
        expect(await version("@types/pg")).toBe("8.20.0");
      } finally {
        await rm(parent, { recursive: true, force: true });
      }
    },
  );
});

describe("ejected catalog records", () => {
  /**
   * `src/app.tsx` holding one sealed template instance root and the record of the assembly it is a
   * part of, and the project store holding both records.
   */
  function catalogued() {
    const code = "export default function App() { return <main>Issues</main>; }\n";
    const assembly = catalogAssemblyRecordV1({
      id: "a:issues",
      blueprint: { name: "CRUD", version: `v:${"a".repeat(32)}` },
      params: { collection: "issues" },
      parts: { main: { state: "present", instance: "i:issues" } },
      borrowed: {},
    });
    const draft = {
      id: "i:issues",
      item: "library:RecordList",
      version: `v:${"a".repeat(32)}`,
      seal: `b3:${"0".repeat(32)}`,
      fills: {},
      assembly: { id: assembly.id, part: "main" },
    } as const;
    const store = new Map<string, CatalogRecordV1>();
    const text = (instance: CatalogRecordV1) => {
      for (const record of [instance, assembly]) store.set(catalogRecordDigestV1(record), record);
      return (
        `/** ${instanceMarkerBodyV1(instance.id, catalogRecordDigestV1(instance))} */\n${code}` +
        `/** ${assemblyMarkerBodyV1(assembly.id, catalogRecordDigestV1(assembly))} */\n`
      );
    };
    const unsealed = normalizeProjectModulesSync([{ path: "src/app.tsx", source: text(draft) }], {
      catalogRecords: (digest) => store.get(digest),
      admitsVehicleSpecifier: () => true,
    }).files;
    const instance = { ...draft, seal: catalogInstanceSealsV1(unsealed).get(draft.id)!.seal };
    const source = text(instance);
    const named = [instance, assembly].map(catalogRecordDigestV1).sort();
    return {
      source,
      records: named.map((digest) => store.get(digest)!),
      resolve: (digest: string) => store.get(digest),
      readCatalogRecords: (digests: readonly string[]) =>
        new Map(
          digests.flatMap((digest) => {
            const record = store.get(digest);
            return record === undefined ? [] : [[digest, record] as const];
          }),
        ),
    };
  }

  /** Reopen `tree` as Karst does without history: its markers resolve against its records file. */
  async function reopened(tree: string) {
    const records = await readTreeCatalogRecordsV1(tree);
    const files = normalizeProjectModulesSync(
      [{ path: "src/app.tsx", source: await readFile(join(tree, "src/app.tsx"), "utf8") }],
      { catalogRecords: (digest) => records.get(digest), admitsVehicleSpecifier: () => true },
    ).files;
    const instances = createCatalogInstancesV1({
      program: null,
      files,
      resolveItem: () => undefined,
    });
    return { list: instances.list(), assemblies: instances.assemblies() };
  }

  const clean = {
    list: { kind: "listed", instances: [{ id: "i:issues", status: { integrity: "clean" } }] },
    assemblies: { kind: "assemblies", assemblies: [{ id: "a:issues", integrity: "clean" }] },
  };

  it("writes the named records beside a portable tree, which reopens every record clean", async () => {
    const fixture = catalogued();
    const parent = await mkdtemp(join(tmpdir(), "karst-eject-records-"));
    try {
      const ejected = await ejectAcceptedProjectV2({
        loaded: loaded(fixture.source, undefined, fixture.resolve),
        name: "records",
        stylesheet: null,
        readCatalogRecords: fixture.readCatalogRecords,
      });
      if (!ejected.ok) throw new Error(JSON.stringify(ejected.diagnostics));
      const text = joinCatalogRecordsFileV1(fixture.records);
      expect(new TextDecoder().decode(ejected.files.get("karst.records.json") as Uint8Array)).toBe(
        text,
      );
      expect(ejected.manifest).toMatchObject({
        revision: 3,
        records: { path: "karst.records.json", byteLength: new TextEncoder().encode(text).length },
      });
      const tree = join(parent, "portable");
      expect(await writeEjectV5(ejected.files, tree)).toEqual({ ok: true });
      expect((await admitEjectV5(tree)).ok).toBe(true);
      expect(await reopened(tree)).toMatchObject(clean);

      // Marker-shaped text the store has no record for is not a marker: the file omits it.
      const literal = `export const sample = "@assembly a:x r:${"c".repeat(32)}";\n`;
      const sampled = await ejectAcceptedProjectV2({
        loaded: loaded(`${fixture.source}${literal}`, undefined, fixture.resolve),
        name: "records",
        stylesheet: null,
        readCatalogRecords: fixture.readCatalogRecords,
      });
      if (!sampled.ok) throw new Error(JSON.stringify(sampled.diagnostics));
      expect(new TextDecoder().decode(sampled.files.get("karst.records.json") as Uint8Array)).toBe(
        text,
      );

      // An edited records file fails the manifest; a tree without one refuses every marker.
      await writeFile(join(tree, "karst.records.json"), `${text} `);
      expect((await admitEjectV5(tree)).ok).toBe(false);
      await expect(reopened(tree)).rejects.toMatchObject({
        code: "KST_TEMPLATE_INSTANCE_MARKER_INVALID",
      });
      await rm(join(tree, "karst.records.json"));
      await expect(reopened(tree)).rejects.toThrow(/KST_TEMPLATE_INSTANCE_MARKER_INVALID/u);
    } finally {
      await rm(parent, { recursive: true, force: true });
    }
  });

  it(
    "opens a folder without history from its records file and keeps the file it found",
    { timeout: 240_000 },
    async () => {
      const fixture = catalogued();
      const parent = await mkdtemp(join(tmpdir(), "karst-records-open-"));
      let service: RunningNodeProjectService | undefined;
      try {
        const root = join(parent, "reopened");
        await mkdir(join(root, "src"), { recursive: true });
        await writeFile(
          join(root, "karst.config.json"),
          JSON.stringify({
            data: { database: { kind: "pglite" } },
            agent: { protocols: ["patch"] },
            authoring: { nativeFilesystem: true },
          }),
        );
        await writeFile(join(root, "src/app.tsx"), fixture.source);
        const text = joinCatalogRecordsFileV1(fixture.records);
        await writeFile(join(root, "karst.records.json"), text);
        await installTestReleasePackages(root);
        const installed = await installTestDependencies(root);
        const project = await validateProjectRoot(root, nodeProjectRootFileSystem);
        service = await startNodeProjectService(
          project,
          { browserPort: await reserveLoopbackPort() },
          { ...TEST_NODE_PROJECT_SERVICE_DEPENDENCIES, projectDependencies: installed },
        );
        await expect
          .poll(() => service!.status().then((status) => status.delivery), {
            timeout: 60_000,
            interval: 100,
          })
          .toMatchObject({ kind: "served", acceptedHead: { seq: 0 } });
        // Delivery found the file it would write and recorded it as written.
        await expect
          .poll(() => existsSync(join(root, ".karst/state/records-file.json")), {
            timeout: 30_000,
          })
          .toBe(true);
        await service.close();
        service = undefined;
        // The store holds the records: the opening accepted, and the file it found stays as it was.
        expect(await readFile(join(root, "karst.records.json"), "utf8")).toBe(text);
        expect(existsSync(join(root, ".karst/state/records-edits"))).toBe(false);
        const history = await openProjectAcceptedHistoryReadOnly(project);
        try {
          expect([
            ...history.readCatalogRecords(fixture.records.map(catalogRecordDigestV1)).keys(),
          ]).toHaveLength(2);
        } finally {
          await history.close();
        }
      } finally {
        await service?.close();
        await rm(parent, { recursive: true, force: true });
      }
    },
  );

  it("writes them in a --karst-compatible tree and none in a runtime-archive tree", async () => {
    const fixture = catalogued();
    const lock = "lockfileVersion: '9.0'\n\nimporters:\n  .: {}\n";
    const revision = acceptedRevisionFixture(
      [{ path: "src/app.tsx", kind: "module", text: fixture.source }],
      [],
      DEFAULT_ADMISSION_CONFIGURATION_V1,
      [
        {
          path: "package.json",
          bytes: new TextEncoder().encode(
            projectManifest("records", LOCAL_KARST, "pnpm", "12.3.4", ALLOW_BUILDS),
          ),
        },
        { path: "pnpm-lock.yaml", bytes: new TextEncoder().encode(lock) },
      ],
      fixture.resolve,
    );
    const config = new TextEncoder().encode(
      JSON.stringify({
        data: { database: { kind: "pglite" } },
        agent: { protocols: ["patch"] },
      }),
    );
    const parent = await mkdtemp(join(tmpdir(), "karst-eject-records-native-"));
    try {
      const compatible = await ejectAcceptedProjectV2({
        loaded: revision,
        name: "records",
        stylesheet: null,
        release: RELEASE,
        native: { karst: "accepted", karstConfig: true },
        karstConfig: config,
        readCatalogRecords: fixture.readCatalogRecords,
      });
      if (!compatible.ok) throw new Error(JSON.stringify(compatible.diagnostics));
      expect(compatible.manifest.records?.path).toBe("karst.records.json");
      const tree = join(parent, "compatible");
      expect(await writeEjectV5(compatible.files, tree)).toEqual({ ok: true });
      expect(await readFile(join(tree, "karst.records.json"), "utf8")).toBe(
        joinCatalogRecordsFileV1(fixture.records),
      );
      expect(await reopened(tree)).toMatchObject(clean);

      const runtime = await ejectAcceptedProjectV2({
        loaded: revision,
        name: "records",
        stylesheet: null,
        release: RELEASE,
        native: { karst: "runtime" },
        readCatalogRecords: () => {
          throw new Error("a runtime-archive export reads no records");
        },
      });
      if (!runtime.ok) throw new Error(JSON.stringify(runtime.diagnostics));
      expect(runtime.files.has("karst.records.json")).toBe(false);
      expect(runtime.manifest.records).toBeUndefined();
    } finally {
      await rm(parent, { recursive: true, force: true });
    }
  });
});
