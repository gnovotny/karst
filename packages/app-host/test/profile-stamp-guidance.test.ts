/**
 * The profile stamp the auth guidance teaches (auth, section people), run on a real
 * host with auth enabled on Postgres, where two invocations' transactions overlap: concurrent stamps
 * leave one row, a create that loses the race reads as already present, and a blank name stamps the
 * email. The example's body runs as written; only its directive moves to the module, so the host
 * serves its functions as module routes.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { projectShape } from "@karst/db/shape";
import { splitFileEnvelope } from "@karst/nf-transform";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { extractStrictGuidanceFences } from "../../authoring-surface/src/guidance-fences.js";
import { projectionFor } from "../../authoring-surface/src/serving.js";
import { deriveProject } from "../../authoring/src/project-derive.js";
import {
  BOUNDED_SERVER_NF_PROFILE,
  buildPartitionedVersionArtifact,
} from "../../authoring/src/publish.js";
import { FsArtifactStore } from "../src/artifact-store.js";
import { ServerHost, type HostConfig } from "../src/host.js";
import { createShapeDatabaseTransactionBinding } from "../src/shape-database.js";
import { USER_ASSERTION_HEADER } from "../src/user-assertion-protocol.js";
import { createUserAssertionSigner, createUserAssertionVerifier } from "../src/user-assertion.js";
import {
  openPostgresTestDatabase,
  type PostgresTestDatabase,
} from "./fixtures/postgres-test-database.js";

const TENANT = "profile-stamp-guidance";
const BEARER = "profile-stamp-guidance-bearer";
const MODULE = "src/people.tsx";

const section = projectionFor({ authEnabled: true, storageEnabled: true, authSignup: "invite" })
  .topics.get("auth")!
  .sections.find((candidate) => candidate.heading === "people")!;
const example = extractStrictGuidanceFences(section.text).find(
  (fence) => fence.info === "tsx" && fence.source.includes("stampProfile"),
)!.source;
/** The example's server files, with `src/people.tsx`'s function directives made one module directive. */
const FILES = splitFileEnvelope(example)
  .filter((file) => file.path !== "src/routes/index.tsx")
  .map((file) =>
    file.path === MODULE
      ? { ...file, source: `"use server";\n${file.source.replace(/^\s*"use server";?\n/gmu, "")}` }
      : file,
  );

const signer = createUserAssertionSigner(TENANT);
const account = (sub: string, name: string) => ({ sub, name, email: `${sub}@example.test` });
const ADA = account("ada", "Ada Lovelace");
const BOB = account("bob", "");

describe("the guidance's profile stamp on a host with auth enabled", () => {
  let root: string;
  let database: PostgresTestDatabase;
  let host: ServerHost;

  beforeAll(async () => {
    expect(FILES.map((file) => file.path).sort()).toEqual([MODULE, "src/server/profile.ts"]);
    const project = await deriveProject(FILES);
    const file = project.files.find((entry) => entry.path === MODULE)!;
    const artifact = await buildPartitionedVersionArtifact({
      project,
      tenantId: TENANT,
      profile: BOUNDED_SERVER_NF_PROFILE,
      base: { imports: file.imports, modulePath: file.path },
    });
    root = await mkdtemp(join(tmpdir(), "karst-profile-stamp-"));
    database = await openPostgresTestDatabase();
    await database.exec(`create schema if not exists karst;`);
    const port = database.port();
    await createShapeDatabaseTransactionBinding(
      port,
      projectShape(artifact.entities ?? []),
    ).bootstrap();
    await new FsArtifactStore(root).publish(artifact);
    host = new ServerHost({
      tenantId: TENANT,
      artifactRoot: root,
      port: 0,
      pg: {} as HostConfig["pg"],
      authToken: BEARER,
      applicationDatabasePort: port,
      budgets: { allocPerRequest: 1_000_000, residueDeadlineMs: 15_000 },
      runtimePackageMaterialIdentity: `b3:${"a".repeat(32)}`,
      userAssertion: createUserAssertionVerifier(signer.verification),
    });
    await host.listen();
    await host.activate(artifact.v);
  }, 120_000);

  afterAll(async () => {
    await host?.close();
    await database?.close();
    if (root !== undefined) await rm(root, { recursive: true, force: true });
  });

  beforeEach(async () => {
    await database.query(`delete from "profile"`);
  });

  const stamp = async (caller: ReturnType<typeof account>) => {
    const response = await fetch(`http://127.0.0.1:${host.port()}/${MODULE}/stampProfile`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${BEARER}`,
        "content-type": "application/json",
        [USER_ASSERTION_HEADER]: signer.mint(
          { ...caller, sid: `session-${caller.sub}`, platformRole: null, roles: [] },
          Date.now(),
        ),
      },
      body: "{}",
    });
    return { status: response.status, body: (await response.json()) as unknown };
  };
  const profiles = async () =>
    (await database.query(`select "user", name from "profile" order by "user"`)).rows;

  it("two concurrent stamps for one account leave one row", async () => {
    const both = await Promise.all([stamp(ADA), stamp(ADA)]);
    expect(both).toEqual([
      { status: 200, body: { ok: true, value: true } },
      { status: 200, body: { ok: true, value: true } },
    ]);
    expect(await profiles()).toEqual([{ user: "ada", name: "Ada Lovelace" }]);
    expect(await stamp(ADA)).toEqual({ status: 200, body: { ok: true, value: true } });
    expect(await profiles()).toHaveLength(1);
  }, 60_000);

  it("a create that loses the race to another load's row reads as already present", async () => {
    // Another load's create, uncommitted: the stamp finds nothing, and its insert waits on the
    // unique index until this commits, then refuses KST_UNIQUE_FIELD_CONFLICT, which the example reads as present.
    const { stamping } = await database.transaction(async (client) => {
      await client.query(
        `insert into "profile" (id, "user", name) values (gen_random_uuid(), 'ada', 'Ada Lovelace')`,
      );
      const stamping = stamp(ADA);
      for (let polls = 0; ; polls++) {
        const waiting = await database.query<{ count: string }>(
          `select count(*) from pg_stat_activity where wait_event_type = 'Lock' and query ilike '%insert into "profile"%'`,
        );
        if (Number(waiting.rows[0]!.count) > 0) break;
        if (polls > 200) throw new Error("the stamp's insert never waited on the held row");
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      // Wrapped, so the transaction commits without awaiting the stamp it holds up.
      return { stamping };
    });
    expect(await stamping).toEqual({ status: 200, body: { ok: true, value: true } });
    expect(await profiles()).toEqual([{ user: "ada", name: "Ada Lovelace" }]);
  }, 60_000);

  it("a blank name stamps the email", async () => {
    expect(await stamp(BOB)).toEqual({ status: 200, body: { ok: true, value: true } });
    expect(await profiles()).toEqual([{ user: "bob", name: "bob@example.test" }]);
  }, 60_000);
});
