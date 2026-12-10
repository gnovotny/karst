// Saving an ephemeral program through the real project runtime: an
// attached agent that did not author the program saves it with save_program while its
// generation run is running and a preview is being assessed; the chain lands on disk under its
// unsaved revision IDs, the author's dirty draft moves to the durable authoring backing, and after
// a restart the program is an ordinary durable one.
import { rm } from "node:fs/promises";
import { expect, it } from "vitest";
import { filesNaming, openAgent } from "./helpers/ephemeral-runtime.js";
import {
  historySourcedFixture,
  startHistorySourcedRuntime,
  waitForServed,
} from "./history-sourced-fixture.js";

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

it("saves another agent's live ephemeral program in place; after a restart it edits, generates and retries as a durable one", async () => {
  const fixture = await historySourcedFixture({ opening: true });
  // The first process's generation run never starts its Pi child, so it is still running while the
  // program is saved; the second process's runs fail at once, so each finishes.
  const probes: ((error: Error) => void)[] = [];
  let hang = true;
  const helmLaunch = {
    installPi: () =>
      hang
        ? new Promise<void>((_resolve, reject) => {
            probes.push(reject);
          })
        : Promise.reject(new Error("no assistant in this test")),
  };
  let started = await startHistorySourcedRuntime(fixture, [], undefined, undefined, undefined, {
    helmLaunch,
  });
  let agent: Awaited<ReturnType<typeof openAgent>> | undefined;
  try {
    await waitForServed(started.runtime, 0);
    const generation = started.runtime.programGeneration!;
    const service = started.runtime.programs!;
    const ask = {
      prompt: "churn report",
      origin: "application",
      persistence: "ephemeral",
      name: "req-t10",
    } as const;
    const generated = await generation.generate(ask);
    if (!generated.ok) throw new Error(JSON.stringify(generated));
    const { programId, runId } = generated;
    const target = { kind: "program", programId };

    // The author settles R0 and R1, then leaves an inadmissible dirty draft.
    agent = await openAgent(fixture.project);
    const r0 = await agent.call(
      "apply_patch",
      { target, patch: add(MAIN(programId), "R0") },
      1,
      "author",
    );
    const source = (await service.open(programId as never))!.head.material.modules[0]!.source;
    const r1 = await agent.call(
      "apply_patch",
      { target, patch: edit(MAIN(programId), source, "R0", "R1") },
      2,
      "author",
    );
    expect(r1, JSON.stringify(r1)).toMatchObject({
      status: "saved",
      persistence: "ephemeral",
      savedHead: null,
    });
    const head = r1.savedBasis.head as string;
    const current = (await service.open(programId as never))!.head.material.modules[0]!.source;
    const dirty = await agent.call(
      "apply_patch",
      { target, patch: edit(MAIN(programId), current, "<p>", "<p title={}>") },
      3,
      "author",
    );
    expect(dirty, JSON.stringify(dirty)).toMatchObject({
      status: "drafted",
      draft: { dirty: true },
      settledHead: head,
    });
    const chain = await service.history(programId as never);
    const revisions = [r0, r1].flatMap((result) => [
      result.savedBasis.head as string,
      (result.savedBasis.head as string).slice("mpr1_b3:".length),
    ]);
    expect(await filesNaming(fixture.root, revisions)).toEqual([]);

    // Another agent saves it while the author dry-runs an edit.
    const save = async (invocation: number, expectedHead = head) => {
      const served = await agent!.call(
        "save_program",
        { programId, expectedHead },
        invocation,
        "saver",
      );
      expect(served, JSON.stringify(served)).toMatchObject({ outcome: "served" });
      return served.value;
    };
    const [saved, previewed] = await Promise.all([
      save(10),
      agent.call(
        "apply_patch",
        { dryRun: true, target, patch: edit(MAIN(programId), source, "R0", "P") },
        4,
        "author",
      ),
    ]);
    expect(saved, JSON.stringify(saved)).toEqual({
      kind: "saved",
      programId,
      revisionId: head,
      baseRevisionId: r0.savedBasis.head,
      head,
      isHead: true,
      resumed: false,
      paths: [MAIN(programId)],
      compatibility: { verdict: "qualified", diagnostics: [] },
    });
    expect(previewed.outcome, JSON.stringify(previewed)).not.toBe("failed");
    expect(await service.history(programId as never)).toEqual(chain);
    expect(service.persistence(programId as never)).toBe("durable");
    expect(await save(11)).toEqual(saved);
    expect(await save(12, r0.savedBasis.head)).toMatchObject({
      kind: "refused",
      diagnostics: [
        { code: "KST_PROGRAM_SAVE_REFUSED", repair: { params: { reason: "already-durable" } } },
      ],
    });
    // On disk: the revisions under their unsaved IDs, and the author's draft in the durable backing.
    expect((await filesNaming(fixture.root, revisions)).length).toBeGreaterThan(0);
    expect(
      (await filesNaming(fixture.root, [programId])).some((path) => path.includes("source-target")),
    ).toBe(true);
    // The run continues on the saved program, which no release or Discard ends any more.
    expect(await generation.status({ programId })).toMatchObject({
      head,
      persistence: "durable",
      savedHead: head,
      run: { runId, status: "running" },
    });
    expect(await started.runtime.programLifetimes!.end(programId as never, "released")).toEqual({
      ok: true,
      programId,
      persistence: "durable",
    });

    // Restart: the program survives with its draft; a save retry, an edit, generate by ID, a
    // retry and the named continuation all succeed.
    agent.close();
    agent = undefined;
    for (const reject of probes.splice(0)) reject(new Error("closed"));
    await started.service.close();
    hang = false;
    started = await startHistorySourcedRuntime(fixture, [], undefined, undefined, undefined, {
      helmLaunch,
    });
    await waitForServed(started.runtime, 0);
    const after = started.runtime.programGeneration!;
    agent = await openAgent(fixture.project);
    // The saved head's recorded programs reopen as stored: the units the save wrote before its pointer.
    const durable = (await started.runtime.programs!.history(programId as never))!.find(
      (row) => row.revisionId === head,
    )!;
    const reopened = await started.runtime.programs!.interpreted({
      programId: programId as never,
      revisionId: head as never,
    });
    expect([reopened.client.id, reopened.server.id]).toEqual([
      durable.interpreted.client,
      durable.interpreted.server,
    ]);
    expect(
      reopened.client.record.units.every(
        (unit) => reopened.client.units.get(unit.unitId) !== undefined,
      ),
    ).toBe(true);
    expect(await save(13)).toMatchObject({ kind: "saved", head, resumed: true });
    expect(
      await agent.call(
        "source_read",
        { target, view: "draft", selections: [{ path: MAIN(programId) }] },
        5,
        "author",
      ),
    ).toMatchObject({ draft: { dirty: true } });
    const r2 = await agent.call(
      "apply_patch",
      {
        target,
        patch: `*** Begin Patch\n*** Add File: karst-programs/${programId}/Other.tsx\n+export function Other() { return <p>R2</p>; }\n*** End Patch\n`,
      },
      6,
      "saver",
    );
    expect(r2, JSON.stringify(r2)).toMatchObject({ status: "saved", persistence: "durable" });
    expect(r2.savedHead).toBe(r2.savedBasis.head);
    const settled = async () => {
      await expect
        .poll(async () => (await after.status({ programId })).run?.status, { timeout: 30_000 })
        .not.toBe("running");
      // The record settles before the runner releases its claim; until then a start answers busy.
      await after.idle();
    };
    await settled();
    expect(
      await after.generate({ origin: "application", prompt: "add a chart", programId }),
    ).toMatchObject({ ok: true, programId });
    await settled();
    expect(await after.retry({ programId })).toMatchObject({ ok: true, programId });
    await settled();
    expect(await after.generate(ask)).toMatchObject({
      ok: false,
      programId,
      diagnostic: {
        code: "KST_PROGRAM_PERSISTENCE_REFUSED",
        repair: {
          params: { reason: "persistence-mismatch", requested: "ephemeral", actual: "durable" },
        },
      },
    });
    expect(await after.generate({ ...ask, persistence: "durable" })).toMatchObject({
      ok: true,
      programId,
    });
    await settled();
    expect(await started.runtime.programs!.ended(programId as never)).toBeNull();
    expect((await started.runtime.programs!.open(programId as never))?.head.revisionId).toBe(
      r2.savedBasis.head,
    );
  } finally {
    agent?.close();
    for (const reject of probes.splice(0)) reject(new Error("closed"));
    await started.service.close();
    await rm(fixture.root, { recursive: true, force: true });
  }
}, 180_000);
