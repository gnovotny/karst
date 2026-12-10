import { PGlite } from "@electric-sql/pglite";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { projectShape } from "../../db/src/shape/projection.js";
import { createPGliteDatabasePort, type DatabasePort } from "@karst/app-host/project-database";
import { runProductionProjectShapeLifecycle } from "../../app-host/src/shape-activation.js";
import { NodeLocalProcessAdapter } from "../src/local-process-lifecycle.js";
import { assessPublishedProjectShapeMisfits } from "../src/project-shape-misfits.js";
import type {
  BoundProjectPublication,
  ProjectPublicationActivationSelector,
} from "../src/publication-store.js";

// The fixture's `publicationAt` stands in for accepted history; the real database and adapter
// select the predecessor.
const fixture = vi.hoisted(() => ({
  publications: new Map<
    string,
    { publication: BoundProjectPublication; selector: ProjectPublicationActivationSelector }
  >(),
  database: undefined as DatabasePort | undefined,
}));
vi.mock("../src/pglite-transport.js", async (original) => ({
  ...(await original<typeof import("../src/pglite-transport.js")>()),
  connectBorrowedPGlite: async () => ({ port: fixture.database, close: async () => undefined }),
}));

// prepareCandidate only reads the database, so one realized and one empty database serve every case.
let realizedDatabase: Promise<PGlite> | undefined;
let emptyDatabase: Promise<PGlite> | undefined;
afterEach(() => {
  fixture.publications.clear();
});
afterAll(async () => {
  await Promise.all(
    [realizedDatabase, emptyDatabase].map(async (database) => (await database)?.close()),
  );
});

function publication(seq: number) {
  const digest = seq.toString(16).padStart(32, "0");
  const selector = {
    head: { sessionId: "session", walEpoch: "epoch", seq, projectId: `npr2_b3:${digest}` as const },
    acceptedRevisionId: `apr2_b3:${digest}` as const,
    acceptedRecordId: `aprr3_b3:${digest}` as const,
  };
  const binding = {
    publicationRef: `pp1_b3:${digest}`,
    acceptedVersionId: `b3:${digest}`,
    acceptedHead: selector.head,
    acceptedRevisionId: selector.acceptedRevisionId,
    acceptedRecordId: selector.acceptedRecordId,
  };
  const stored = {
    receipt: {
      publicationRef: binding.publicationRef,
      versionId: binding.acceptedVersionId,
      sourceOnly: { schema: false, server: true, database: false, zero: false, docker: false },
    },
    material: {
      files: [
        {
          storageKey: "server/accepted-artifact.json",
          servedPath: "/__karst/internal/server/accepted-artifact.json",
          role: "server-artifact",
          digest: `b3:${digest}`,
        },
      ],
    },
  } as unknown as BoundProjectPublication;
  fixture.publications.set(selector.acceptedRevisionId, { publication: stored, selector });
  return { binding, selector, stored };
}

async function setup(realized = true) {
  const served = publication(1);
  const committed = publication(2);
  const candidate = publication(3);
  const database = await (realized
    ? (realizedDatabase ??= (async () => {
        const database = new PGlite();
        await runProductionProjectShapeLifecycle({
          port: createPGliteDatabasePort(database),
          projection: projectShape([]),
          tenantId: "project-session",
          activeVersion: committed.binding.acceptedVersionId,
          readVersionEntities: async () => [],
          activationInput: {
            tenantId: "project-session",
            moduleId: committed.binding.acceptedVersionId,
            acceptedSelector: committed.selector,
            shapes: [],
          },
        });
        return database;
      })())
    : (emptyDatabase ??= Promise.resolve(new PGlite())));
  fixture.database = createPGliteDatabasePort(database);
  const lease = {
    root: ".",
    socketPath: ".karst/lease",
    dev: 1,
    ino: 2,
    ownershipToken: "12345678",
  };
  const publicationAt = vi.fn(async (selector: ProjectPublicationActivationSelector) => {
    const found = fixture.publications.get(selector.acceptedRevisionId);
    if (found === undefined) throw new TypeError("accepted history cannot load the revision");
    return found.publication;
  });
  const adapter = new NodeLocalProcessAdapter({
    project: {
      root: "/tmp/predecessor-fixture",
      karstDirectory: "/tmp/predecessor-fixture/.karst",
      configuration: { data: { database: { kind: "pglite" } } },
    } as never,
    lease: { ...lease, identity: { dev: 1, ino: 2 } } as never,
    publicationAt,
    installationEpochIdentity: `b3:${"0".repeat(32)}`,
    portForGeneration: () => 12345,
    borrowedPglite: async () => ({
      kind: "pglite-project",
      resourceManifestDigest: `b3:${"1".repeat(32)}`,
      socketPath: "/tmp/predecessor-fixture/pglite.sock",
      binding: {
        revision: 1,
        projectInstanceId: `local-app:${"1".repeat(32)}`,
        incarnation: "1",
        token: "1".repeat(32),
        manifestDigest: `b3:${"2".repeat(32)}`,
      },
    }),
  });
  const prepare = () =>
    adapter.prepareCandidate({
      projectRoot: ".",
      lease,
      generation: 3,
      publication: candidate.binding,
      previousPublication: served.binding,
    });
  return { adapter, prepare, candidate, committed, served, database, publicationAt };
}

describe("database activation predecessor", () => {
  it.each([false, true])(
    "uses committed schema authority when the older served application uses a database: %s",
    async (server) => {
      const { prepare, committed, served: previous, database, publicationAt } = await setup();
      const served = fixture.publications.get(previous.selector.acceptedRevisionId)!;
      fixture.publications.set(served.selector.acceptedRevisionId, {
        ...served,
        publication: {
          ...served.publication,
          receipt: {
            ...served.publication.receipt,
            sourceOnly: { ...served.publication.receipt.sourceOnly, server },
          },
        },
      });
      expect((await prepare()).predecessor?.publication).toEqual(committed.binding);
      expect(publicationAt).toHaveBeenCalledWith(committed.selector);
      expect((await database.query("select count(*) from karst.version_activations")).rows).toEqual(
        [{ count: 1 }],
      );
    },
  );

  it("does not presume a served publication activated an empty database", async () => {
    const { prepare } = await setup(false);
    expect((await prepare()).predecessor).toBeUndefined();
  });

  it("refuses a committed selector history cannot build", async () => {
    const { prepare, committed } = await setup();
    fixture.publications.delete(committed.selector.acceptedRevisionId);
    await expect(prepare()).rejects.toMatchObject({
      code: "KST_SERVER_ACTIVATION_HANDOFF_REFUSED",
      message: expect.stringContaining(
        "committed database activation has no exact retained publication",
      ),
      repair: { params: { reason: "missing-durable-publication" } },
    });
  });

  it("resolves a handed publication only for the exact record it was handed for", async () => {
    const { adapter, prepare, candidate, publicationAt } = await setup();
    fixture.publications.delete(candidate.selector.acceptedRevisionId);
    // The same head and revision under another record id (a spoofed or recaptured record).
    adapter.handPublication(candidate.stored, {
      ...candidate.selector,
      acceptedRecordId: `aprr3_b3:${"c".repeat(32)}`,
    });
    await expect(prepare()).rejects.toMatchObject({
      code: "KST_SERVER_ACTIVATION_HANDOFF_REFUSED",
      repair: { params: { reason: "missing-durable-publication" } },
    });
    expect(publicationAt).toHaveBeenCalledWith(candidate.selector);
    adapter.releaseHanded();
    publicationAt.mockClear();
    adapter.handPublication(candidate.stored, candidate.selector);
    await prepare();
    expect(publicationAt).not.toHaveBeenCalledWith(candidate.selector);
  });

  it("refuses KST_DATABASE_EXECUTION_FAILED when history cannot build the activated prior a shape read needs", async () => {
    const { database } = await setup();
    await expect(
      assessPublishedProjectShapeMisfits({
        port: createPGliteDatabasePort(database),
        tenantId: "project-session",
        publicationAt: async () => {
          throw new TypeError("accepted history cannot load the revision");
        },
        target: [],
        signal: new AbortController().signal,
      }),
    ).rejects.toMatchObject({
      code: "KST_DATABASE_EXECUTION_FAILED",
      repair: { params: { reason: "authoritative-prior-version-unreadable" } },
    });
  });

  it("refuses a retained publication with a different server version", async () => {
    const { prepare, committed, served } = await setup();
    fixture.publications.set(committed.selector.acceptedRevisionId, {
      selector: committed.selector,
      publication: served.stored,
    });
    await expect(prepare()).rejects.toMatchObject({
      code: "KST_SERVER_ACTIVATION_HANDOFF_REFUSED",
      message: expect.stringContaining("committed database activation differs"),
      repair: { params: { reason: "durable-identity-mismatch" } },
    });
  });
});
