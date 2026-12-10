// Ephemeral program targets through the real project runtime: the runtime
// selects in-memory authoring and evidence backings per live ephemeral program, settles source
// edits and template fills in memory, mints and creates an unnamed create in
// one call, and refuses every reference to an ended program with KST_PROGRAM_ENDED.
import { spawn } from "node:child_process";
import { chmod, readFile, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { PROGRAM_GENERATION_PATHS_V1 } from "@karst/browser-shell/program-protocol";
import { CONVERSATION_PATHS_V1, conversationCommandsPathV1 } from "@karst/chat/protocol";
import { expect, it } from "vitest";
import { filesNaming, openAgent } from "./helpers/ephemeral-runtime.js";
import {
  historySourcedFixture,
  startHistorySourcedRuntime,
  waitForServed,
} from "./history-sourced-fixture.js";

const FAKE_PI = fileURLToPath(new URL("./helpers/fake-pi-rpc.mjs", import.meta.url));
const MAIN = (programId: string) => `karst-programs/${programId}/Main.tsx`;
const add = (path: string, body: string) =>
  `*** Begin Patch\n*** Add File: ${path}\n+export default function Main() { return <p>${body}</p>; }\n*** End Patch\n`;
const edit = (path: string, source: string, from: string, to: string) =>
  `*** Begin Patch\n*** Update File: ${path}\n@@\n${source
    .trimEnd()
    .split("\n")
    .map((line) => `-${line}`)
    .join("\n")}\n` +
  `${source
    .trimEnd()
    .replace(from, to)
    .split("\n")
    .map((line) => `+${line}`)
    .join("\n")}\n*** End Patch\n`;
const ended = (programId: string, reason = "restart") => ({
  outcome: "refused",
  diagnostics: [
    {
      code: "KST_PROGRAM_ENDED",
      repair: { id: "generate-fresh-program", params: { reason, programId } },
    },
  ],
});

it("authors ephemeral programs in memory through the runtime and refuses them after restart", async () => {
  const fixture = await historySourcedFixture({ opening: true });
  // The generation run's Pi child never starts: its Pi install waits until the service closes, so
  // the run is still running at shutdown and the next start's recovery interrupts it.
  const probes: ((error: Error) => void)[] = [];
  const helmLaunch = {
    installPi: () =>
      new Promise<void>((_resolve, reject) => {
        probes.push(reject);
      }),
  };
  let started = await startHistorySourcedRuntime(fixture, [], undefined, undefined, undefined, {
    helmLaunch,
  });
  let agent: Awaited<ReturnType<typeof openAgent>> | undefined;
  try {
    await waitForServed(started.runtime, 0);
    const generation = started.runtime.programGeneration!;
    const service = started.runtime.programs!;

    // An application generates an ephemeral program; its run holds the host-minted ID.
    const generated = await generation.generate({
      prompt: "churn report",
      origin: "application",
      persistence: "ephemeral",
      name: "req-t05",
    });
    if (!generated.ok) throw new Error(JSON.stringify(generated));
    const programId = generated.programId;
    expect(service.persistence(programId as never)).toBe("ephemeral");

    // An attached MCP agent, not the generation conversation, writes and edits that program.
    agent = await openAgent(fixture.project);
    const target = { kind: "program", programId };
    const r0 = await agent.call("apply_patch", { target, patch: add(MAIN(programId), "R0") }, 1);
    expect(r0, JSON.stringify(r0)).toMatchObject({
      status: "saved",
      target,
      persistence: "ephemeral",
      savedHead: null,
      settledHead: r0.savedBasis.head,
    });
    const source = (await service.open(programId as never))!.head.material.modules[0]!.source;
    const r1 = await agent.call(
      "apply_patch",
      { target, patch: edit(MAIN(programId), source, "R0", "R1") },
      2,
    );
    expect(r1, JSON.stringify(r1)).toMatchObject({
      status: "saved",
      persistence: "ephemeral",
      savedHead: null,
      settledHead: r1.savedBasis.head,
    });
    // An exact retry returns the retained result; nothing runs again.
    expect(
      await agent.call(
        "apply_patch",
        { target, patch: edit(MAIN(programId), source, "R0", "R1") },
        2,
      ),
    ).toEqual(r1);
    expect((await service.history(programId as never))!.map((row) => row.revisionId)).toEqual([
      r1.savedBasis.head,
      r0.savedBasis.head,
    ]);
    // A template fill on the unsaved head goes through the same target. The
    // template imports karst/catalog from the admitted library even though the application does
    // not import it. The fill settles a new in-memory revision.
    const filled = await agent.call(
      "application_write",
      {
        target,
        operations: [
          {
            kind: "instance.create",
            template: { library: "CalloutElement" },
            fills: {},
            placement: { kind: "new-module", path: `karst-programs/${programId}/Note.tsx` },
          },
        ],
      },
      8,
    );
    expect(filled, JSON.stringify(filled)).toMatchObject({
      status: "saved",
      entries: [{ index: 0, outcome: "changed", instance: { id: expect.any(String) } }],
      target,
      persistence: "ephemeral",
      savedHead: null,
      settledHead: filled.savedBasis.head,
      diagnostics: [],
    });
    expect((await service.history(programId as never))!.map((row) => row.revisionId)).toEqual([
      filled.savedBasis.head,
      r1.savedBasis.head,
      r0.savedBasis.head,
    ]);

    // An unnamed ephemeral create names its root karst-programs/<slug>/; one call mints the ID
    // from the slug, rebases the paths onto it and creates the program. A retry returns it again.
    const ephemeralCreate = {
      kind: "program",
      intent: "create",
      head: null,
      persistence: "ephemeral",
    };
    const unnamed = await agent.call(
      "apply_patch",
      {
        target: { kind: "program" },
        basis: ephemeralCreate,
        patch: add("karst-programs/report/Main.tsx", "Q0"),
      },
      3,
      "creator",
    );
    const minted = unnamed.target?.programId as string;
    expect(minted).toMatch(/^report-[0-9a-f]{16}$/u);
    expect(unnamed, JSON.stringify(unnamed)).toMatchObject({
      status: "saved",
      persistence: "ephemeral",
      savedHead: null,
      settledHead: unnamed.savedBasis.head,
      rebasedRoot: { from: "karst-programs/report/", to: `karst-programs/${minted}/` },
    });
    expect(
      (await service.open(minted as never))!.head.material.modules.map((module) => module.path),
    ).toEqual([MAIN(minted)]);
    expect(
      await agent.call(
        "apply_patch",
        {
          target: { kind: "program" },
          basis: ephemeralCreate,
          patch: add("karst-programs/report/Main.tsx", "Q0"),
        },
        3,
        "creator",
      ),
    ).toEqual(unnamed);
    expect(await service.history(minted as never)).toHaveLength(1);
    expect(
      await agent.call(
        "apply_patch",
        {
          dryRun: true,
          target: { kind: "program" },
          basis: ephemeralCreate,
          patch: add("karst-programs/report/Main.tsx", "P"),
        },
        5,
      ),
    ).toMatchObject({ outcome: "refused", diagnostics: [{ code: "KST_SOURCE_REQUEST_INVALID" }] });

    // Only each program's marker (its generation record) is on disk: no program revision, head,
    // compatibility, draft, evidence or invocation-result record names either program or any of
    // their revisions, by full ID or by its hash.
    const marker = (id: string) => [`.karst/state/programs/generation/${id}.json`];
    const revisions = [r0, r1, filled, unnamed].flatMap((result) => [
      result.savedBasis.head as string,
      (result.savedBasis.head as string).slice("mpr1_b3:".length),
    ]);
    for (const id of [programId, minted])
      expect(await filesNaming(fixture.root, [id]), id).toEqual(marker(id));
    expect(await filesNaming(fixture.root, revisions)).toEqual([]);

    // A durable target's result reports its saved head as its settled head.
    const durable = { kind: "program", programId: "durable-t05" };
    const d0 = await agent.call(
      "apply_patch",
      { target: durable, patch: add(MAIN("durable-t05"), "D0") },
      8,
    );
    expect(d0, JSON.stringify(d0)).toMatchObject({
      status: "saved",
      target: durable,
      persistence: "durable",
      settledHead: d0.savedBasis.head,
      savedHead: d0.savedBasis.head,
    });

    // Restart ends both ephemeral programs.
    agent.close();
    agent = undefined;
    // Release the waiting Pi install only once the runner stopped settling runs: until then a
    // retry reports the run busy, afterwards generation-unavailable (neither starts anything).
    const closing = started.service.close();
    // A retry that starts a run ends the poll at once and fails it.
    let retried: string | undefined;
    await expect
      .poll(
        async () => {
          const refused = await generation.retry({ programId });
          retried = refused.ok
            ? "started"
            : (refused.diagnostic.repair.params as { reason?: string }).reason;
          return retried === "started" || retried === "generation-unavailable";
        },
        { timeout: 30_000, interval: 10 },
      )
      .toBe(true);
    expect(retried).toBe("generation-unavailable");
    for (const reject of probes.splice(0)) reject(new Error("closed"));
    await closing;
    started = await startHistorySourcedRuntime(fixture, [], undefined, undefined, undefined, {
      helmLaunch,
    });
    await waitForServed(started.runtime, 0);
    agent = await openAgent(fixture.project);
    // A retried invocation, a new edit, a read and the unnamed create's retry each report the end.
    expect(
      await agent.call(
        "apply_patch",
        { target, patch: edit(MAIN(programId), source, "R0", "R1") },
        2,
      ),
    ).toMatchObject(ended(programId));
    expect(
      await agent.call(
        "apply_patch",
        { target, patch: add(`karst-programs/${programId}/Other.tsx`, "R2") },
        6,
      ),
    ).toMatchObject(ended(programId));
    expect(
      await agent.call("source_read", { target, selections: [{ path: MAIN(programId) }] }, 7),
    ).toMatchObject(ended(programId));
    expect(
      await agent.call(
        "apply_patch",
        {
          target: { kind: "program" },
          basis: ephemeralCreate,
          patch: add("karst-programs/report/Main.tsx", "Q0"),
        },
        3,
        "creator",
      ),
    ).toMatchObject(ended(minted));
    // The interrupted generation run cannot be retried, and nothing ran again.
    const run = (await started.runtime.programGeneration!.status({ programId })).run;
    expect(run?.status).toBe("interrupted");
    expect(await started.runtime.programGeneration!.retry({ programId })).toMatchObject({
      ok: false,
      diagnostic: {
        code: "KST_PROGRAM_ENDED",
        repair: { params: { reason: "restart", programId } },
      },
    });
    expect((await started.runtime.programGeneration!.status({ programId })).run?.runId).toBe(
      run?.runId,
    );
    for (const id of [programId, minted])
      expect(await filesNaming(fixture.root, [id]), id).toEqual(marker(id));
    expect(await filesNaming(fixture.root, revisions)).toEqual([]);
  } finally {
    agent?.close();
    for (const reject of probes.splice(0)) reject(new Error("closed"));
    await started.service.close();
    await rm(fixture.root, { recursive: true, force: true });
  }
}, 180_000);

it("after a program ends, in-flight previews neither grow status nor cache an owner; a failed teardown step names its owner and program", async () => {
  const fixture = await historySourcedFixture({ opening: true });
  const probes: ((error: Error) => void)[] = [];
  const helmLaunch = {
    installPi: () =>
      new Promise<void>((_resolve, reject) => {
        probes.push(reject);
      }),
  };
  const started = await startHistorySourcedRuntime(fixture, [], undefined, undefined, undefined, {
    helmLaunch,
  });
  const generationDirectory = `${fixture.root}/.karst/state/programs/generation`;
  let agent: Awaited<ReturnType<typeof openAgent>> | undefined;
  try {
    await waitForServed(started.runtime, 0);
    const generated = await started.runtime.programGeneration!.generate({
      prompt: "churn report",
      origin: "application",
      persistence: "ephemeral",
      name: "req-t09r",
    });
    if (!generated.ok) throw new Error(JSON.stringify(generated));
    const programId = generated.programId;
    const target = { kind: "program", programId };
    agent = await openAgent(fixture.project);
    expect(
      await agent.call("apply_patch", { target, patch: add(MAIN(programId), "R0") }, 1),
    ).toMatchObject({ status: "saved" });
    const diagnostics = async () => (await started.runtime.status()).diagnostics;
    const before = (await diagnostics()).length;

    // The run is still running; its settlement cannot write, so the generation step fails.
    await chmod(generationDirectory, 0o500);
    const endResult = await started.runtime.programLifetimes!.end(programId as never, "released");
    if (!endResult.ok || endResult.persistence !== "ephemeral")
      throw new Error(JSON.stringify(endResult));
    const failures = await endResult.teardown;
    await chmod(generationDirectory, 0o700);
    expect(failures.map((failure) => failure.owner)).toEqual(["generation"]);
    const reported = (await diagnostics()).slice(before);
    expect(reported, JSON.stringify(reported)).toMatchObject([
      { code: "KST_RUNTIME_OPERATION_FAILED", repair: { params: { component: "program-end" } } },
    ]);
    const evidence = (reported[0]!.repair!.params as { evidence: string }).evidence;
    expect(evidence).toContain("generation teardown of ");
    expect(evidence).toContain(programId);

    // Previews of the ended program, from a turn still streaming, and later reads each reach the
    // owner, which refuses with KST_PROGRAM_ENDED; none of it reaches status.
    const after = (await diagnostics()).length;
    for (const round of [1, 2, 3]) {
      agent.notify({ phase: "start", toolName: "apply_patch" }, 20 + round);
      agent.notify(
        {
          phase: "delta",
          delta: JSON.stringify({
            target,
            patch: add(`karst-programs/${programId}/Other.tsx`, "P"),
          }),
        },
        20 + round,
      );
      expect(
        await agent.call(
          "source_read",
          { target, selections: [{ path: MAIN(programId) }] },
          30 + round,
        ),
      ).toMatchObject(ended(programId, "released"));
      agent.notify({ phase: "settled" }, 20 + round);
    }
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect((await diagnostics()).length).toBe(after);
  } finally {
    await chmod(generationDirectory, 0o700).catch(() => undefined);
    agent?.close();
    for (const reject of probes.splice(0)) reject(new Error("closed"));
    await started.service.close();
    await rm(fixture.root, { recursive: true, force: true });
  }
}, 180_000);

it("with auth enabled, a no-role account's generate and chat each make a user program that an author's tools read as absent", async () => {
  const fixture = await historySourcedFixture({
    opening: true,
    auth: { enabled: true, signup: "open" },
  });
  const probes: ((error: Error) => void)[] = [];
  // Pi installs once the generation run's start has failed; a launch then runs the fake Pi and
  // records its MCP client file (the grant's credential) by session id.
  let piInstalled = false;
  const launches = new Map<string, string>();
  const helmLaunch: NonNullable<Parameters<typeof startHistorySourcedRuntime>[5]>["helmLaunch"] = {
    installPi: () =>
      piInstalled
        ? Promise.resolve()
        : new Promise<void>((_resolve, reject) => {
            probes.push(reject);
          }),
    preferences: {
      read: async () => ({ harness: "pi", model: "fake/fake-model", reasoning: "low" }),
      replace: async () => undefined,
    },
    spawn: (command, env) => {
      launches.set(
        command.argv[command.argv.indexOf("--session-id") + 1]!,
        join(dirname(env.KARST_PI_MCP_CONFIG!), "mcp-client.json"),
      );
      return spawn(process.execPath, [FAKE_PI, ...command.argv], {
        cwd: command.cwd,
        env: { ...env, PI_FAKE_SCENARIO: JSON.stringify({}) },
        stdio: ["pipe", "pipe", "pipe"],
      });
    },
  };
  const started = await startHistorySourcedRuntime(fixture, [], undefined, undefined, undefined, {
    helmLaunch,
  });
  let agent: Awaited<ReturnType<typeof openAgent>> | undefined;
  let terminal: Awaited<ReturnType<typeof openAgent>> | undefined;
  try {
    await waitForServed(started.runtime, 0);
    const service = started.runtime.programs!;
    const origin = new URL(started.runtime.browserUrl).origin;
    const account = (email: string, invite?: string) =>
      fetch(`${origin}/__karst/auth/sign-up/email`, {
        method: "POST",
        headers: {
          origin,
          "content-type": "application/json",
          ...(invite === undefined ? {} : { cookie: invite }),
        },
        body: JSON.stringify({ email, password: "a long password", name: email }),
      });
    const adminLink = await fetch(new URL(started.runtime.auth!.adminLink!, origin), {
      redirect: "manual",
    });
    const owner = await account(
      "owner@example.test",
      adminLink.headers.getSetCookie()[0]!.split(";", 1)[0]!,
    );
    expect(owner.status).toBe(200);
    const signUp = await account("ada@example.test");
    expect(signUp.status).toBe(200);
    const adaUserId = ((await signUp.clone().json()) as { user: { id: string } }).user.id;
    const cookie = signUp.headers
      .getSetCookie()
      .find((line) => line.includes(".session_token="))!
      .split(";", 1)[0]!;
    const clientOf = async (session?: string) => {
      const page = await fetch(
        `${origin}/`,
        session === undefined ? {} : { headers: { cookie: session } },
      );
      const payload = /data-project-bootstrap>([^<]+)<\/script>/.exec(await page.text())?.[1];
      return (JSON.parse(payload!) as { browserClientId: string }).browserClientId;
    };
    const client = await clientOf(cookie);
    const asAda = (path: string, body?: unknown) =>
      fetch(`${origin}${path}`, {
        method: body === undefined ? "GET" : "POST",
        headers: {
          origin,
          cookie,
          "content-type": "application/json",
          "x-karst-project-client": client,
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });

    // `generate` through the real route: the name binds in Ada's own key.
    const generated = (await (
      await asAda(PROGRAM_GENERATION_PATHS_V1.generate, {
        revision: 1,
        prompt: "churn report",
        name: "churn",
      })
    ).json()) as { kind: string; programId: string };
    expect(generated, JSON.stringify(generated)).toMatchObject({ kind: "started" });
    const programId = generated.programId;
    expect(
      await (
        await asAda(PROGRAM_GENERATION_PATHS_V1.resolveName, { revision: 1, name: "churn" })
      ).json(),
    ).toMatchObject({ programId });
    const anonymousClient = await clientOf();
    expect(
      await (
        await fetch(`${origin}${PROGRAM_GENERATION_PATHS_V1.resolveName}`, {
          method: "POST",
          headers: {
            origin,
            "content-type": "application/json",
            "x-karst-project-client": anonymousClient,
          },
          body: JSON.stringify({ revision: 1, name: "churn" }),
        })
      ).json(),
    ).toMatchObject({ programId: null });

    // Her program's chat: the real row records her, so she reaches it. A chat's create waits for
    // the run's child start, which this test's Pi install holds; failing it leaves the run's reservation.
    for (const reject of probes.splice(0)) reject(new Error("no Pi in this test"));
    const created = (await (
      await asAda(CONVERSATION_PATHS_V1.collection, {
        id: "create-1",
        kind: "program",
        programId,
      })
    ).json()) as { ok: boolean; conversationId: string };
    expect(created, JSON.stringify(created)).toMatchObject({ ok: true });
    expect(
      await (
        await asAda(CONVERSATION_PATHS_V1.subscriptions, {
          subscribe: [{ conversationId: created.conversationId }],
        })
      ).json(),
    ).toEqual({ ok: true, subscriptions: [created.conversationId] });
    // Dev and app chats stay the author tier's.
    const helmChat = await asAda(CONVERSATION_PATHS_V1.collection, {
      id: "create-2",
      kind: "helm",
    });
    expect([helmChat.status, ((await helmChat.json()) as { code: string }).code]).toEqual([
      403,
      "KST_ROLE_REQUIRED",
    ]);

    // A fresh create from her chat is hers, not the project's: the owner is the one her chat's
    // grant carries, which Helm's attach binding wrote. A terminal naming her conversation's key
    // while no grant of it is live acts for the project.
    terminal = await openAgent(fixture.project);
    const before = await terminal.call(
      "apply_patch",
      {
        target: { kind: "program" },
        basis: { kind: "program", intent: "create", head: null, persistence: "ephemeral" },
        patch: add("karst-programs/early/Main.tsx", "E0"),
      },
      5,
      created.conversationId,
    );
    expect(before, JSON.stringify(before)).toMatchObject({ status: "saved" });
    expect(await service.open(before.target.programId as never)).toMatchObject({
      scope: "project",
    });
    piInstalled = true;
    const start = await asAda(conversationCommandsPathV1(created.conversationId), {
      id: "start-1",
      command: { type: "start" },
    });
    expect(await start.json()).toMatchObject({ ok: true });
    const credential = (
      JSON.parse(await readFile(launches.get(created.conversationId)!, "utf8")) as {
        credential: string;
      }
    ).credential;
    agent = await openAgent(
      fixture.project,
      { client: "pi", key: created.conversationId },
      credential,
    );
    const made = await agent.call(
      "apply_patch",
      {
        target: { kind: "program" },
        basis: { kind: "program", intent: "create", head: null, persistence: "ephemeral" },
        patch: add("karst-programs/notes/Main.tsx", "N0"),
      },
      1,
      created.conversationId,
    );
    expect(made, JSON.stringify(made)).toMatchObject({ status: "saved", persistence: "ephemeral" });
    const minted = made.target.programId as string;
    expect(await service.open(minted as never)).toMatchObject({
      scope: "user",
      ownerUserId: adaUserId,
    });

    // An attachment with no bound program acts at the author tier, and neither program exists for it.
    const programs = await terminal.call(
      "read_programs",
      { query: { kind: "list" } },
      2,
      "terminal",
    );
    expect(JSON.stringify(programs)).not.toContain(minted);
    expect(JSON.stringify(programs)).not.toContain(programId);
    expect(
      JSON.stringify(
        await terminal.call(
          "read_programs",
          { query: { kind: "program", programId: minted } },
          3,
          "terminal",
        ),
      ),
    ).toContain("KST_PROGRAM_HEAD_CONFLICT");
    expect(
      await terminal.call(
        "source_list",
        { target: { kind: "program", programId: minted } },
        4,
        "terminal",
      ),
    ).toMatchObject({ diagnostics: [{ code: "KST_PROGRAM_HEAD_CONFLICT" }] });
  } finally {
    agent?.close();
    terminal?.close();
    for (const reject of probes.splice(0)) reject(new Error("closed"));
    await started.service.close();
    await rm(fixture.root, { recursive: true, force: true });
  }
}, 180_000);
